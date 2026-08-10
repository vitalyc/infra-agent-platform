/**
 * Cancel while a job sits waiting on agent-ui approval with nobody there to answer it.
 *
 * Before this mechanism existed, a job stuck in `awaiting_user` had exactly two ways out: the
 * operator responds, or the approval timeout elapses (which, per policy, usually just
 * auto-accepts and runs the job anyway — not a way to actually stop it). This proves DevOps now
 * has a real way to reach in from the portal: CancelSignal races the operator-approval promise,
 * and the now-pointless agent-ui prompt gets dismissed rather than sitting there forever.
 */
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { runPackageCommandJob } = require(path.join(__dirname, "..", "src", "packageCommandJobRunner"));
const { CancelSignal } = require(path.join(__dirname, "..", "src", "cancelSignal"));
const { LocalUiBridge } = require(path.join(__dirname, "..", "src", "localUiBridge"));

(async () => {
  const localUiBridge = new LocalUiBridge();
  const cancelSignal = new CancelSignal();
  const jobId = "job-awaiting-1";
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "cancel-approval-"));

  const job = {
    job_id: jobId,
    command_ref: "smoke/awaiting",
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
    cancelSignal,
    forceUserApproval: true,
  });

  // Let the job actually register its approval wait with the bridge before we act on it.
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(localUiBridge.getPendingState().awaiting_count, 1, "agent-ui should show one pending card");

  cancelSignal.mark(jobId);
  const result = await runPromise;

  assert.equal(result.cancelled, true, "runPackageCommandJob must report cancelled, not user_rejected/failed");
  assert.equal(
    localUiBridge.getPendingState().awaiting_count,
    0,
    "the agent-ui prompt must be dismissed, not left showing a job the portal already cancelled",
  );

  const resultPost = posts.find((p) => p.url.endsWith("/result"));
  assert.ok(resultPost, "a terminal result must be posted");
  assert.equal(resultPost.body.state, "cancelled");
  assert.equal(resultPost.body.cancelled, true);
  assert.equal(resultPost.body.reason, "cancelled_by_operator");

  fs.rmSync(workDir, { recursive: true, force: true });

  console.log("cancelDuringApproval.test.js: all assertions passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
