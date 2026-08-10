/**
 * Reproduces job-47 (the incident that motivated the whole cancel mechanism): a spawned install
 * process blocked forever reading interactive stdin input ("Enter the path of the folder to
 * compress:") that will never arrive, wedging the agent's single in-flight job slot — and every
 * job queued behind it on that host — permanently, since nothing could previously kill it.
 *
 * Verifies runPackageCommandJob's execution-phase cancel-check (packageCommandJobRunner.js, the
 * ~1s poll alongside killTimer/livenessTimer): once CancelSignal.mark(jobId) is called, the stuck
 * child is killed quickly and the job reports a "cancelled" result — not "failed" and not an
 * indefinite hang.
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
  zip.addFile(
    "stuck.sh",
    Buffer.from(
      "#!/bin/bash\nread -p 'Enter the path of the folder to compress: ' ans\necho \"got: $ans\"\n",
    ),
  );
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

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "cancel-exec-"));
  const cancelSignal = new CancelSignal();
  const jobId = "job-stuck-1";

  const job = {
    job_id: jobId,
    command_ref: "smoke/stuck",
    package: {
      package_key: "smoke",
      package_version: "1.0.0",
      artifact: { kind: "zip", url: `http://127.0.0.1:${port}/x.zip`, sha256, size_bytes: zipBuf.length },
    },
    entry: { relative_path: "stuck.sh", kind: "bat_cmd", argv_extra: [] },
    policy: { require_user_approval: false },
    // Deliberately much larger than how long this test waits before cancelling, so a pass here
    // proves the *cancel* mechanism killed it — not the pre-existing job timeout.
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

  // Give the process a moment to actually spawn and block on stdin before cancelling it.
  await new Promise((r) => setTimeout(r, 1500));

  const cancelledAt = Date.now();
  cancelSignal.mark(jobId);

  const result = await runPromise;
  const detectMs = Date.now() - cancelledAt;

  assert.ok(detectMs < 5000, `cancel must be detected within a few seconds (~1s poll), took ${detectMs}ms`);
  assert.equal(result.cancelled, true, "runPackageCommandJob's return value must report cancelled");

  const resultPost = posts.find((p) => p.url.endsWith("/result"));
  assert.ok(resultPost, "a terminal result must be posted (the job must not just vanish)");
  assert.equal(resultPost.body.state, "cancelled");
  assert.equal(resultPost.body.cancelled, true);
  assert.equal(resultPost.body.reason, "cancelled_by_operator");

  // The timeout-path terminal state ("failed", exit_code 124) must NOT have fired instead —
  // that would mean the cancel didn't actually pre-empt the job's own 60s timeout.
  assert.notEqual(resultPost.body.state, "failed");

  // The spawned pid must have been reported (portal display + orphan self-heal both need this).
  const pidPost = posts.find((p) => p.url.endsWith("/progress") && p.body.pid != null);
  assert.ok(pidPost, "a progress post carrying the spawned process's pid must be sent");
  assert.equal(pidPost.body.phase, "running");
  assert.ok(Number.isInteger(pidPost.body.pid) && pidPost.body.pid > 0);

  server.close();
  fs.rmSync(workDir, { recursive: true, force: true });

  console.log("cancelDuringExecution.test.js: all assertions passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
