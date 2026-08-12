/**
 * Regression for the job-58 failure mode: Cancel while an s3_tree download of a large file is
 * in progress left the job stuck in "cancelling…" for hours. Cancel was reconciled into
 * CancelSignal, but materializeS3Tree / downloadToFile only checked the wall-clock deadline —
 * never isCancelled — so the transfer ran to completion (or deadline) before anything noticed.
 *
 * Stub serves one slow multi-MB object; we mark cancel mid-stream and assert the job ends as
 * cancelled within a few seconds (not after the whole file finishes).
 */
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { runPackageCommandJob } = require(path.join(__dirname, "..", "src", "packageCommandJobRunner"));
const { CancelSignal } = require(path.join(__dirname, "..", "src", "cancelSignal"));

const FILE_NAME = "big-driver.exe";
const FILE_SIZE = 8_000_000; // 8 MB — large enough that a throttled stream outlives the cancel race

(async () => {
  let bytesServed = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname.endsWith("/manifest")) {
      const body = JSON.stringify({
        kind: "s3_tree",
        source: "installator_version",
        name: "Cudasnyk",
        file_count: 1,
        files: [{ name: FILE_NAME, size_bytes: FILE_SIZE, etag: "x" }],
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(body);
    }
    const m = url.pathname.match(/\/objects\/([^/]+)$/);
    if (m && decodeURIComponent(m[1]) === FILE_NAME) {
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(FILE_SIZE),
      });
      const chunk = Buffer.alloc(64_000, 1);
      let written = 0;
      const pump = () => {
        if (res.writableEnded || res.destroyed) return;
        while (written < FILE_SIZE) {
          const n = Math.min(chunk.length, FILE_SIZE - written);
          written += n;
          bytesServed = written;
          res.write(chunk.subarray(0, n));
          // ~50ms between chunks so cancel has wall-clock time to land mid-transfer.
          setTimeout(pump, 50);
          return;
        }
        res.end();
      };
      pump();
      return;
    }
    res.writeHead(404);
    res.end("no");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const manifestUrl = `http://127.0.0.1:${port}/api/v1/agents/agent-1/installator/versions/Cudasnyk/manifest`;

  const posts = [];
  async function requestJson(method, url, token, body) {
    posts.push({ url, body });
    return {};
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "cancel-dl-"));
  const cancelSignal = new CancelSignal();
  const jobId = "job-58-cancel-dl";

  const job = {
    job_id: jobId,
    command_ref: "Cudasnyk/download",
    package: {
      package_key: "Cudasnyk",
      package_version: "1.0.0",
      artifact: {
        kind: "s3_tree",
        source: "installator_version",
        name: "Cudasnyk",
        url: manifestUrl,
      },
    },
    entry: { run: false },
    policy: { require_user_approval: false },
    timeout_seconds: 600,
  };

  const runPromise = runPackageCommandJob({
    job,
    agentId: "agent-1",
    controlPlaneBaseUrl: "http://stub.invalid",
    controlToken: "t",
    requestJson,
    timeoutMs: 30_000,
    localUiBridge: null,
    workDir,
    cancelSignal,
    downloadMaxAttempts: 1,
    progressIntervalMs: 500,
  });

  // Wait until the stub has actually started streaming bytes, then cancel.
  const waitStart = Date.now();
  while (bytesServed < 200_000 && Date.now() - waitStart < 15_000) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(bytesServed > 0, "stub must have started streaming before cancel");

  const cancelledAt = Date.now();
  cancelSignal.mark(jobId);

  const result = await runPromise;
  const detectMs = Date.now() - cancelledAt;

  assert.ok(
    detectMs < 8_000,
    `cancel mid-download must abort within a few seconds, took ${detectMs}ms (bytesServed=${bytesServed})`,
  );
  assert.equal(result.cancelled, true, "runPackageCommandJob must report cancelled");
  assert.ok(
    bytesServed < FILE_SIZE,
    `download must stop before the full file is served (served ${bytesServed} of ${FILE_SIZE})`,
  );

  const resultPost = posts.find((p) => p.url.endsWith("/result"));
  assert.ok(resultPost, "a terminal result must be posted");
  assert.equal(resultPost.body.state, "cancelled");
  assert.equal(resultPost.body.cancelled, true);
  assert.equal(resultPost.body.reason, "cancelled_by_operator");

  server.close();
  fs.rmSync(workDir, { recursive: true, force: true });

  console.log("cancelDuringDownload.test.js: all assertions passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
