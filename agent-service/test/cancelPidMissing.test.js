/**
 * Follow-up to job-47: an operator reported that after they killed a job's process manually
 * (Task Manager) instead of waiting on the portal's Cancel button, the job stayed stuck showing
 * "cancelling…" forever. This test covers the specific piece of that fix that lives inside
 * packageCommandJobRunner.js's cancel-check: when the check fires and the recorded pid is
 * *already* gone, it must resolve immediately with a clear "job_pid_not_found" reason instead of
 * sending a signal to a dead pid and waiting on the liveness timer's next tick.
 *
 * (The other half of that fix — reconciling a job an agent has no in-memory record of at all,
 * e.g. after an agent-service restart — is covered separately; see docs/agent-api.md's
 * active_job_pids section.)
 */
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const crypto = require("node:crypto");
const AdmZip = require("adm-zip");
const { runPackageCommandJob } = require(path.join(__dirname, "..", "src", "packageCommandJobRunner"));
const { CancelSignal } = require(path.join(__dirname, "..", "src", "cancelSignal"));

(async () => {
  const zip = new AdmZip();
  // Deliberately NOT `exec sleep 60`: bash spawning sleep as a true child (inheriting bash's
  // stdout/stderr pipes) means that once we SIGKILL bash directly, sleep keeps running orphaned
  // and holds those pipes open — so Node's ChildProcess "close" event (which waits for stdio to
  // fully drain, not just for the process to exit) never fires at all. That is precisely the
  // realistic case this test needs: an operator's Task Manager "End Task" on the wrapper process
  // does not kill its children either, and without a pid-liveness check of its own, nothing would
  // ever resolve this job (the existing 5s livenessTimer would eventually catch it too, but the
  // point of this check is to notice — and report clearly — much faster than that).
  zip.addFile("sleeper.sh", Buffer.from("#!/bin/bash\nsleep 60\n"));
  const zipBuf = zip.toBuffer();
  const sha256 = crypto.createHash("sha256").update(zipBuf).digest("hex");

  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(zipBuf.length) });
    res.end(zipBuf);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  const posts = [];
  async function requestJson(method, url, token, body) {
    posts.push({ url, body });
    return {};
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "cancel-pid-missing-"));
  const cancelSignal = new CancelSignal();
  const jobId = "job-pid-missing-1";

  const job = {
    job_id: jobId,
    command_ref: "smoke/sleeper",
    package: {
      package_key: "smoke",
      package_version: "1.0.0",
      artifact: { kind: "zip", url: `http://127.0.0.1:${port}/x.zip`, sha256, size_bytes: zipBuf.length },
    },
    entry: { relative_path: "sleeper.sh", kind: "bat_cmd", argv_extra: [] },
    policy: { require_user_approval: false },
    timeout_seconds: 60,
  };

  const runPromise = runPackageCommandJob({
    job,
    agentId: "agent-1",
    controlPlaneBaseUrl: "http://stub.invalid",
    controlToken: "t",
    requestJson,
    timeoutMs: 5000,
    localUiBridge: null,
    workDir,
    cancelSignal,
  });

  // Wait for the spawn + pid progress post, then pull the real pid out of it.
  const pid = await new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      const p = posts.find((x) => x.url.endsWith("/progress") && x.body.pid != null);
      if (p) return resolve(p.body.pid);
      if (Date.now() - start > 4000) return reject(new Error("never saw a pid progress post"));
      setTimeout(check, 50);
    };
    check();
  });

  // Operator kills it directly (Task Manager equivalent) — out of band, no cancel requested yet.
  process.kill(pid, "SIGKILL");
  await new Promise((r) => setTimeout(r, 300)); // let it actually die

  // Only *afterward* does a cancel arrive (portal Cancel button, or a reconciliation pass).
  const cancelledAt = Date.now();
  cancelSignal.mark(jobId);

  const result = await runPromise;
  const detectMs = Date.now() - cancelledAt;

  assert.ok(
    detectMs < 3000,
    `an already-dead pid must resolve almost immediately on the next 1s check, took ${detectMs}ms`,
  );
  assert.equal(result.cancelled, true);

  const resultPost = posts.find((p) => p.url.endsWith("/result"));
  assert.ok(resultPost, "a terminal result must be posted");
  assert.equal(resultPost.body.state, "cancelled");
  assert.equal(resultPost.body.cancelled, true);
  assert.equal(
    resultPost.body.reason,
    "job_pid_not_found",
    "reason must clearly say the pid was gone, not the generic cancelled_by_operator",
  );

  server.close();
  fs.rmSync(workDir, { recursive: true, force: true });

  console.log("cancelPidMissing.test.js: all assertions passed");
  // The orphaned `sleep 60` grandchild (see comment above) still holds this process's stdio pipe
  // fds open, which would otherwise keep the event loop alive for the rest of its 60s — force
  // exit now that every assertion has actually run.
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
