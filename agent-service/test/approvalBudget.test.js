/**
 * Approval wait must not consume the download/run wall-clock budget.
 *
 * Portal jobs use user_approval_timeout_seconds (e.g. 600) with a shorter timeout_seconds for
 * work. If budgetStartedAt ran from job start, auto-accept then immediately failed with
 * download_deadline_exceeded and no install logs.
 */
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const crypto = require("node:crypto");
const AdmZip = require("adm-zip");
const { runPackageCommandJob } = require(path.join(__dirname, "..", "src", "packageCommandJobRunner"));
const { LocalUiBridge } = require(path.join(__dirname, "..", "src", "localUiBridge"));

(async () => {
  const scriptName = process.platform === "win32" ? "noop.ps1" : "noop.sh";
  const scriptBody =
    process.platform === "win32" ? "Write-Host ok\r\nexit 0\r\n" : "#!/bin/sh\necho ok\nexit 0\n";
  const zip = new AdmZip();
  zip.addFile(scriptName, Buffer.from(scriptBody));
  const zipBuf = zip.toBuffer();
  const sha256 = crypto.createHash("sha256").update(zipBuf).digest("hex");

  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(zipBuf.length) });
    res.end(zipBuf);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;

  const localUiBridge = new LocalUiBridge();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "approval-budget-"));
  const jobId = "job-approval-budget-1";
  const posts = [];

  const job = {
    job_id: jobId,
    command_ref: "smoke/approval-budget",
    timeout_seconds: 60,
    package: {
      package_key: "smoke",
      package_version: "1.0.0",
      artifact: {
        kind: "zip",
        url: `http://127.0.0.1:${port}/pkg.zip`,
        sha256,
        size_bytes: zipBuf.length,
      },
    },
    entry: { relative_path: scriptName },
    policy: {
      require_user_approval: true,
      user_approval_timeout_seconds: 10,
      user_approval_auto_accept_on_timeout: true,
    },
  };

  async function requestJson(_method, url, _token, body) {
    posts.push({ url, body });
    return {};
  }

  const started = Date.now();
  const result = await runPackageCommandJob({
    job,
    agentId: "agent-1",
    controlPlaneBaseUrl: "http://stub.invalid",
    controlToken: "t",
    requestJson,
    timeoutMs: 15000,
    localUiBridge,
    workDir,
    forceUserApproval: true,
  });
  const elapsedMs = Date.now() - started;

  assert.equal(result.exitCode, 0, "auto-accept must still run the package successfully");
  assert.ok(elapsedMs >= 9000, `expected to wait ~approval timeout, elapsed=${elapsedMs}`);

  const reasons = posts.filter((p) => p.url.endsWith("/result")).map((p) => p.body && p.body.reason);
  assert.ok(
    !reasons.some((r) => r && /download_deadline_exceeded/i.test(String(r))),
    `must not fail with download_deadline_exceeded after approval wait; reasons=${JSON.stringify(reasons)}`,
  );

  const states = posts.filter((p) => p.url.endsWith("/state")).map((p) => p.body && p.body.state);
  assert.ok(
    states.includes("downloading") || states.includes("running"),
    `expected work states, got ${JSON.stringify(states)}`,
  );

  server.close();
  fs.rmSync(workDir, { recursive: true, force: true });
  console.log("approvalBudget.test.js: all assertions passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
