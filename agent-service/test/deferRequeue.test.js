/**
 * "Deferred" used to be a one-way trip: an operator hitting Defer in agent-ui made the job runner
 * post a terminal `state: "deferred"` result, and control-plane treated "deferred" as fully
 * terminal — no requeue path existed anywhere (docs/review-2026-07.md, docs/improvement-plan.md
 * item 0.1). The user's own report: "operator clicks deferred and doesn't know for how long, or
 * how to get back to it."
 *
 * Fixed end-to-end: defer now posts to POST .../jobs/{id}/defer instead of a terminal /result
 * (control-plane requeues it — see jobDefer.test.js on that side), and the operator's chosen
 * snooze length flows from agent-ui's click through LocalUiBridge into that POST body. This
 * covers the agent-side half: LocalUiBridge.defer/takeDeferMinutes, and both job runners
 * (packageCommandJobRunner, injectoRecipeJobRunner) posting /defer with the right minutes instead
 * of ending the job.
 */
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { runPackageCommandJob } = require(path.join(__dirname, "..", "src", "packageCommandJobRunner"));
const { runInjectoRecipeJob } = require(path.join(__dirname, "..", "src", "injectoRecipeJobRunner"));
const { LocalUiBridge } = require(path.join(__dirname, "..", "src", "localUiBridge"));

function makePackageJob(jobId) {
  return {
    job_id: jobId,
    command_ref: "smoke/deferrable",
    package: {
      package_key: "smoke",
      package_version: "1.0.0",
      artifact: { kind: "zip", url: "http://unused.invalid/x.zip", sha256: "a".repeat(64) },
    },
    entry: { relative_path: "noop.sh" },
    policy: {
      require_user_approval: true,
      user_approval_timeout_seconds: 600,
      user_approval_auto_accept_on_timeout: true,
    },
  };
}

async function main() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "defer-requeue-"));

  // --- 1) LocalUiBridge itself: defer(actionId, minutes) + takeDeferMinutes -------------------
  {
    const bridge = new LocalUiBridge();
    const jobId = "job-bridge-unit-1";
    const approvalPromise = bridge.waitForPackageJobApproval({ job_id: jobId, command_ref: "x" }, 60000);
    await new Promise((r) => setTimeout(r, 20));

    const actionId = bridge.getPendingState().actions[0].id;
    bridge.defer(actionId, 45);
    const decision = await approvalPromise;
    assert.equal(decision, "defer");

    // One-shot: read once, get 45; read again for a job with nothing recorded, get the fallback.
    assert.equal(bridge.takeDeferMinutes(jobId, 999), 45);
    assert.equal(bridge.takeDeferMinutes(jobId, 999), 999, "must be popped, not reusable across defers");

    // Invalid/omitted minutes must not be recorded at all (falls straight to fallback).
    const approvalPromise2 = bridge.waitForPackageJobApproval({ job_id: jobId, command_ref: "x" }, 60000);
    await new Promise((r) => setTimeout(r, 20));
    const actionId2 = bridge.getPendingState().actions[0].id;
    bridge.defer(actionId2, -5);
    await approvalPromise2;
    assert.equal(bridge.takeDeferMinutes(jobId, 10), 10);
  }

  // --- 2) packageCommandJobRunner: defer posts /defer (not /result) with the chosen minutes ----
  {
    const localUiBridge = new LocalUiBridge();
    const jobId = "job-defer-package-1";
    const job = makePackageJob(jobId);
    const posts = [];
    async function requestJson(method, url, token, body) {
      posts.push({ url, body });
      return {};
    }

    const runPromise = runPackageCommandJob({
      job,
      agentId: "agent-1",
      controlPlaneBaseUrl: "http://stub.invalid",
      controlToken: "t",
      requestJson,
      timeoutMs: 5000,
      localUiBridge,
      workDir,
      deferDefaultMinutes: 10,
      forceUserApproval: true,
    });

    await new Promise((r) => setTimeout(r, 50));
    const actionId = localUiBridge.getPendingState().actions[0].id;
    localUiBridge.defer(actionId, 45);

    const result = await runPromise;
    assert.equal(result.deferred, true);
    assert.equal(result.minutes, 45);

    const deferPost = posts.find((p) => p.url.endsWith("/defer"));
    assert.ok(deferPost, "must POST to .../defer");
    assert.equal(deferPost.body.job_id, jobId);
    assert.equal(deferPost.body.agent_id, "agent-1");
    assert.equal(deferPost.body.minutes, 45);

    assert.ok(!posts.some((p) => p.url.endsWith("/result")), "defer must NOT post a terminal /result");
  }

  // --- 3) packageCommandJobRunner: falls back to deferDefaultMinutes when operator didn't pick one
  {
    const localUiBridge = new LocalUiBridge();
    const jobId = "job-defer-package-2";
    const job = makePackageJob(jobId);
    const posts = [];
    async function requestJson(method, url, token, body) {
      posts.push({ url, body });
      return {};
    }

    const runPromise = runPackageCommandJob({
      job,
      agentId: "agent-1",
      controlPlaneBaseUrl: "http://stub.invalid",
      controlToken: "t",
      requestJson,
      timeoutMs: 5000,
      localUiBridge,
      workDir,
      deferDefaultMinutes: 20,
      forceUserApproval: true,
    });

    await new Promise((r) => setTimeout(r, 50));
    const actionId = localUiBridge.getPendingState().actions[0].id;
    localUiBridge.defer(actionId); // no minutes passed

    const result = await runPromise;
    assert.equal(result.minutes, 20, "must fall back to deferDefaultMinutes");
    const deferPost = posts.find((p) => p.url.endsWith("/defer"));
    assert.equal(deferPost.body.minutes, 20);
  }

  // --- 4) injectoRecipeJobRunner: same defer-requeue behavior for the recipe job type -----------
  {
    const localUiBridge = new LocalUiBridge();
    const jobId = "job-defer-recipe-1";
    const job = {
      job_id: jobId,
      recipe_name: "smoke-recipe",
      policy: {
        require_user_approval: true,
        user_approval_timeout_seconds: 600,
        user_approval_auto_accept_on_timeout: true,
      },
      steps: [],
    };
    const posts = [];
    async function requestJson(method, url, token, body) {
      posts.push({ url, body });
      return {};
    }

    const runPromise = runInjectoRecipeJob({
      job,
      agentId: "agent-1",
      controlPlaneBaseUrl: "http://stub.invalid",
      controlToken: "t",
      requestJson,
      timeoutMs: 5000,
      localUiBridge,
      workDir,
      deferDefaultMinutes: 30,
      forceUserApproval: true,
    });

    await new Promise((r) => setTimeout(r, 50));
    const actionId = localUiBridge.getPendingState().actions[0].id;
    localUiBridge.defer(actionId, 15);

    const result = await runPromise;
    assert.equal(result.deferred, true);
    assert.equal(result.minutes, 15);

    const deferPost = posts.find((p) => p.url.endsWith("/defer"));
    assert.ok(deferPost, "recipe job must also POST to .../defer");
    assert.equal(deferPost.body.minutes, 15);
    assert.ok(!posts.some((p) => p.url.endsWith("/result")), "recipe defer must NOT post a terminal /result");
  }

  fs.rmSync(workDir, { recursive: true, force: true });
  console.log("deferRequeue.test.js: all assertions passed");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
