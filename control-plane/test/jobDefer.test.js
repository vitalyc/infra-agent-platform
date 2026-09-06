/**
 * "Defer" (operator postpone) used to be a one-way trip to a terminal `deferred` status with no
 * requeue path — silently killing the job despite its name (flagged in docs/review-2026-07.md and
 * docs/improvement-plan.md item 0.1). This covers the fix: defer requeues the job (`status:
 * "queued"` + `retry_after`), the assignment poll withholds it until `retry_after` elapses, and
 * both a portal operator and the owning agent itself (agent-ui's local "Run now") can clear the
 * snooze early via `run-now`.
 *
 * Spawns the real control-plane server as a subprocess and drives it over HTTP — see
 * jobCancel.test.js's header comment for why (server.js runs main() with side effects at require
 * time, so Store isn't separately unit-testable).
 */
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { spawn } = require("node:child_process");

const PORT = 18840 + (process.pid % 500);
const BASE = `http://127.0.0.1:${PORT}`;
const UI_TOKEN = "test-ui-token";
const BOOTSTRAP_TOKEN = "test-bootstrap-token";

function uiHeaders() {
  return { Authorization: `Bearer ${UI_TOKEN}`, "Content-Type": "application/json" };
}

async function waitForServer(child, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/api/v1/ui/jobs`, { headers: uiHeaders() });
      if (r.status === 200) return;
    } catch {
      // not up yet
    }
    if (child.exitCode !== null) throw new Error(`server exited early with code ${child.exitCode}`);
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("server did not become ready in time");
}

async function main() {
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cp-defer-")), "state.json");
  const child = spawn(process.execPath, [path.join(__dirname, "..", "src", "server.js")], {
    env: {
      ...process.env,
      CONTROL_PLANE_BIND: "127.0.0.1",
      CONTROL_PLANE_PORT: String(PORT),
      CONTROL_PLANE_UI_TOKEN: UI_TOKEN,
      CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
      CONTROL_PLANE_STATE_FILE: stateFile,
      CONTROL_PLANE_API_LOG: "false",
      CONTROL_PLANE_DEBUG_TOKEN: "",
      AUTH_SERVICE_BASE_URL: "",
      COGNITO_POOL_ID: "",
      COGNITO_CLIENT_ID: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverOutput = "";
  child.stdout.on("data", (d) => (serverOutput += d.toString()));
  child.stderr.on("data", (d) => (serverOutput += d.toString()));

  try {
    await waitForServer(child);

    async function enroll(agentId) {
      const r = await fetch(`${BASE}/api/v1/agents/enroll`, {
        method: "POST",
        headers: { Authorization: `Bearer ${BOOTSTRAP_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: agentId, host_facts: {} }),
      });
      assert.equal(r.status, 200, "enroll should succeed");
      return r.json();
    }

    async function createJob(agentId) {
      const r = await fetch(`${BASE}/api/v1/jobs`, {
        method: "POST",
        headers: uiHeaders(),
        body: JSON.stringify({
          type: "package_command",
          targets: { agent_ids: [agentId] },
          command_ref: "smoke/hello",
          package: {
            package_key: "smoke",
            package_version: "1.0.0",
            artifact: { kind: "zip", url: "https://example.invalid/x.zip", sha256: "a".repeat(64) },
          },
          entry: { relative_path: "hello.bat", kind: "bat_cmd" },
          policy: { require_user_approval: false },
        }),
      });
      const parsed = await r.json();
      assert.equal(r.status, 201, `job creation should succeed: ${JSON.stringify(parsed)}`);
      return parsed;
    }

    async function getUiJob(jobId) {
      const r = await fetch(`${BASE}/api/v1/ui/jobs/${jobId}`, { headers: uiHeaders() });
      assert.equal(r.status, 200);
      return (await r.json()).job;
    }

    async function deferJob(jobId, agentId, controlToken, minutes) {
      const r = await fetch(`${BASE}/api/v1/jobs/${jobId}/defer`, {
        method: "POST",
        headers: { Authorization: `Bearer ${controlToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: agentId, minutes }),
      });
      return { status: r.status, body: await r.json() };
    }

    async function getAssignments(agentId, controlToken) {
      const r = await fetch(`${BASE}/api/v1/agents/${agentId}/assignments`, {
        headers: { Authorization: `Bearer ${controlToken}` },
      });
      assert.equal(r.status, 200);
      return r.json();
    }

    async function runNow(jobId, headers, body) {
      const r = await fetch(`${BASE}/api/v1/jobs/${jobId}/run-now`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body || {}),
      });
      return { status: r.status, body: await r.json() };
    }

    // --- 1) defer requeues instead of ending the job, and withholds it until retry_after --------
    {
      const { control_token: controlToken } = await enroll("agent-defer-a");
      const { job_id: jobId } = await createJob("agent-defer-a");

      // Simulate the agent picking it up and reaching awaiting_user before the operator defers.
      await fetch(`${BASE}/api/v1/jobs/${jobId}/state`, {
        method: "POST",
        headers: { Authorization: `Bearer ${controlToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: "agent-defer-a", state: "awaiting_user" }),
      });

      const { status, body } = await deferJob(jobId, "agent-defer-a", controlToken, 30);
      assert.equal(status, 200);
      assert.equal(body.status, "queued");
      assert.equal(body.defer_count, 1);
      assert.ok(body.retry_after);

      const job = await getUiJob(jobId);
      assert.equal(job.status, "queued", "deferred job must be requeued, not terminal");
      assert.equal(job.defer_count, 1);
      assert.ok(job.retry_after);

      // 30 minutes out — must NOT be re-offered yet.
      const assignments = await getAssignments("agent-defer-a", controlToken);
      assert.ok(
        !assignments.pending_jobs.some((j) => j.job_id === jobId),
        "a freshly-deferred job must not be re-offered before retry_after elapses",
      );
      // But it must be visible in deferred_jobs — agent-ui's own "Deferred" list (and Run now
      // button) reads this, since a snoozed job is otherwise invisible to the very operator who
      // deferred it until the timer elapses on its own.
      const deferredEntry = assignments.deferred_jobs.find((j) => j.job_id === jobId);
      assert.ok(deferredEntry, "deferred_jobs must surface the snoozed job");
      assert.equal(deferredEntry.defer_count, 1);
      assert.ok(deferredEntry.retry_after);

      // Defer again — count increments, job stays requeued (not capped/escalated).
      const second = await deferJob(jobId, "agent-defer-a", controlToken, 15);
      assert.equal(second.status, 200);
      assert.equal(second.body.defer_count, 2);

      const jobAfterSecondDefer = await getUiJob(jobId);
      assert.equal(jobAfterSecondDefer.status, "queued");
    }

    // --- 2) operator "run now" (portal) clears the snooze immediately ---------------------------
    {
      const { control_token: controlToken } = await enroll("agent-defer-b");
      const { job_id: jobId } = await createJob("agent-defer-b");
      await deferJob(jobId, "agent-defer-b", controlToken, 60);

      const before = await getAssignments("agent-defer-b", controlToken);
      assert.ok(!before.pending_jobs.some((j) => j.job_id === jobId));

      const { status, body } = await runNow(jobId, uiHeaders());
      assert.equal(status, 200);
      assert.equal(body.status, "queued");
      assert.equal(body.already_due, false);

      const job = await getUiJob(jobId);
      assert.equal(job.retry_after, null, "retry_after must be cleared");

      const after = await getAssignments("agent-defer-b", controlToken);
      assert.ok(
        after.pending_jobs.some((j) => j.job_id === jobId),
        "run-now must make the job immediately assignable again",
      );

      // Idempotent: already due, not an error.
      const second = await runNow(jobId, uiHeaders());
      assert.equal(second.status, 200);
      assert.equal(second.body.already_due, true);
    }

    // --- 3) the owning agent can also call run-now (agent-ui's local proxy path) ----------------
    {
      const { control_token: controlTokenC } = await enroll("agent-defer-c");
      const { job_id: jobIdC } = await createJob("agent-defer-c");
      await deferJob(jobIdC, "agent-defer-c", controlTokenC, 60);

      // No portal auth at all — just the agent's own control_token + its own agent_id in the body.
      const asAgent = await runNow(jobIdC, { Authorization: `Bearer ${controlTokenC}` }, { agent_id: "agent-defer-c" });
      assert.equal(asAgent.status, 200);
      assert.equal(asAgent.body.already_due, false);

      // But that same agent must not be able to reach into a DIFFERENT agent's deferred job.
      const { control_token: controlTokenD } = await enroll("agent-defer-d");
      const { job_id: jobIdD } = await createJob("agent-defer-d");
      await deferJob(jobIdD, "agent-defer-d", controlTokenD, 60);

      const crossAgent = await runNow(
        jobIdD,
        { Authorization: `Bearer ${controlTokenC}` },
        { agent_id: "agent-defer-c" }, // valid token for agent-c, but job belongs to agent-d
      );
      assert.equal(crossAgent.status, 403, "one agent must not be able to run-now another agent's job");
      assert.equal(crossAgent.body.error, "job_agent_mismatch");

      // And a request with neither a valid agent token nor UI auth must be rejected outright.
      const noAuth = await runNow(jobIdD, {});
      assert.equal(noAuth.status, 401);
    }

    // --- 4) DevOps can still cancel a deferred (snoozed) job from the portal --------------------
    // Deferring goes back to `status: "queued"` on purpose — no separate "deferred" state — so
    // Store.requestJobCancel's existing "queued" branch (finalize immediately, never dispatched)
    // already covers this with zero extra code. Locking that in explicitly here.
    {
      const { control_token: controlToken } = await enroll("agent-defer-f");
      const { job_id: jobId } = await createJob("agent-defer-f");
      await deferJob(jobId, "agent-defer-f", controlToken, 60);

      const before = await getUiJob(jobId);
      assert.equal(before.status, "queued");
      assert.ok(before.retry_after, "job must be snoozed before we try cancelling it");

      const cancelRes = await fetch(`${BASE}/api/v1/jobs/${jobId}/cancel`, { method: "POST", headers: uiHeaders() });
      const cancelBody = await cancelRes.json();
      assert.equal(cancelRes.status, 200);
      assert.equal(cancelBody.status, "cancelled");
      assert.equal(cancelBody.pending_agent_confirmation, false, "a deferred job was never dispatched, so this is immediate");

      const after = await getUiJob(jobId);
      assert.equal(after.status, "cancelled");

      // And it must be gone from deferred_jobs (it's terminal now, not still snoozed).
      const assignments = await getAssignments("agent-defer-f", controlToken);
      assert.ok(!assignments.deferred_jobs.some((j) => j.job_id === jobId));
    }

    // --- 5) error cases ---------------------------------------------------------------------
    {
      const { control_token: controlToken } = await enroll("agent-defer-e");
      const { job_id: jobId } = await createJob("agent-defer-e");

      // Cancel it first so it's terminal, then defer must be rejected.
      await fetch(`${BASE}/api/v1/jobs/${jobId}/cancel`, { method: "POST", headers: uiHeaders() });
      const deferred = await deferJob(jobId, "agent-defer-e", controlToken, 10);
      assert.equal(deferred.status, 400, "cannot defer an already-terminal job");

      const runNowUnknown = await runNow("job-does-not-exist", uiHeaders());
      assert.equal(runNowUnknown.status, 404);

      // run-now on a job that's not deferred at all (no retry_after) must be a no-op success.
      const { job_id: freshJobId } = await createJob("agent-defer-e");
      const runNowFresh = await runNow(freshJobId, uiHeaders());
      assert.equal(runNowFresh.status, 200);
      assert.equal(runNowFresh.body.already_due, true);
    }

    console.log("jobDefer.test.js: all assertions passed");
  } catch (e) {
    console.error("--- server stdout/stderr ---\n" + serverOutput);
    throw e;
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 200));
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
