/**
 * Retry-on-flaky-network for downloads. Requested after job-45's token bug was fixed, with the
 * follow-up concern: client machines can sit on an arena's own network (unlike control-plane's
 * side, which is always a well-behaved AWS link), so a dropped connection mid-transfer should
 * recover on its own instead of failing the whole install.
 */
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  materializeS3Tree,
  downloadWithRetry,
  isRetryableTransferError,
} = require(path.join(__dirname, "..", "src", "packageCommandJobRunner"));

// --- isRetryableTransferError classification -------------------------------

assert.equal(isRetryableTransferError(new Error("connect ECONNRESET")), true);
assert.equal(isRetryableTransferError(new Error("socket hang up")), true);
assert.equal(isRetryableTransferError(new Error("download_timeout")), true);
assert.equal(isRetryableTransferError(new Error("download_incomplete_100_of_500")), true);
assert.equal(isRetryableTransferError(new Error("size_mismatch:a.bin:100_vs_200")), true);
assert.equal(isRetryableTransferError(new Error("sha256_mismatch")), true);
{
  const e = new Error("download_http_503");
  e.statusCode = 503;
  assert.equal(isRetryableTransferError(e), true, "5xx is retryable");
}
{
  // The job's own wall-clock budget must never be retried — that would defeat its purpose.
  const e = new Error("download_deadline_exceeded_60s");
  e.code = "download_deadline_exceeded";
  assert.equal(isRetryableTransferError(e), false);
}
{
  // Operator cancel mid-download must abort immediately, not burn the retry budget.
  const e = new Error("cancelled_by_operator");
  e.code = "cancelled_by_operator";
  assert.equal(isRetryableTransferError(e), false);
}
{
  const e = new Error("download_http_404");
  e.statusCode = 404;
  assert.equal(isRetryableTransferError(e), false, "a real 404 is not a network blip");
}
assert.equal(isRetryableTransferError(new Error("unsafe_object_name:../etc")), false);
assert.equal(isRetryableTransferError(new Error("invalid_s3_tree_manifest_url")), false);
assert.equal(isRetryableTransferError(null), false);

// --- downloadWithRetry: backoff, cap, and deadline interaction -------------

(async () => {
  {
    let calls = 0;
    const result = await downloadWithRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error("ECONNRESET");
        return "ok";
      },
      { maxAttempts: 5, baseDelayMs: 10 },
    );
    assert.equal(result, "ok");
    assert.equal(calls, 3, "recovers after two transient failures");
  }

  {
    // Non-retryable errors must not be retried even once more than necessary.
    let calls = 0;
    await assert.rejects(
      () =>
        downloadWithRetry(
          async () => {
            calls += 1;
            const e = new Error("download_http_403");
            e.statusCode = 403;
            throw e;
          },
          { maxAttempts: 5, baseDelayMs: 10 },
        ),
      /download_http_403/,
    );
    assert.equal(calls, 1, "a real auth/permission error fails on the first try");
  }

  {
    // Exhausting the budget must surface the LAST error, not swallow it.
    let calls = 0;
    await assert.rejects(
      () =>
        downloadWithRetry(
          async () => {
            calls += 1;
            throw new Error(`ECONNRESET attempt ${calls}`);
          },
          { maxAttempts: 3, baseDelayMs: 5 },
        ),
      /attempt 3/,
    );
    assert.equal(calls, 3, "stops at maxAttempts, does not retry forever");
  }

  {
    // A deadline that has already passed must abort immediately, not spend time retrying.
    let calls = 0;
    const start = Date.now();
    await assert.rejects(
      () =>
        downloadWithRetry(
          async () => {
            calls += 1;
            throw new Error("ECONNRESET");
          },
          {
            maxAttempts: 10,
            baseDelayMs: 50,
            checkDeadline: () => {
              if (calls >= 2) {
                const e = new Error("download_deadline_exceeded_1s");
                e.code = "download_deadline_exceeded";
                throw e;
              }
            },
          },
        ),
      /download_deadline_exceeded/,
    );
    assert.ok(calls <= 3, `deadline should cut retries short, got ${calls} calls`);
    assert.ok(Date.now() - start < 2000, "must not sleep through an already-exceeded deadline");
  }

  {
    // onRetry fires with attempt/max/delay so callers can log and rewind progress counters.
    const seen = [];
    let calls = 0;
    await downloadWithRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error("ETIMEDOUT");
        return "done";
      },
      {
        maxAttempts: 5,
        baseDelayMs: 5,
        onRetry: (attempt, max, err, delayMs) => seen.push({ attempt, max, delayMs, msg: err.message }),
      },
    );
    assert.equal(seen.length, 2, "onRetry called once per failed attempt, not on the final success");
    assert.equal(seen[0].attempt, 1);
    assert.equal(seen[1].attempt, 2);
    assert.equal(seen[0].max, 5);
  }

  // --- integration: materializeS3Tree survives a connection that drops mid-file -------------

  {
    const FILES = [
      { name: "a.bin", size: 30_000 },
      { name: "b.bin", size: 30_000 },
    ];
    let requestsForB = 0;

    const server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname.endsWith("/manifest")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ files: FILES.map((f) => ({ name: f.name, size_bytes: f.size })) }));
      }
      const m = url.pathname.match(/\/objects\/([^/]+)$/);
      if (m) {
        const name = decodeURIComponent(m[1]);
        const meta = FILES.find((f) => f.name === name);
        if (name === "b.bin") {
          requestsForB += 1;
          if (requestsForB === 1) {
            // Simulate an arena network dropping the connection partway through the file:
            // send a Content-Length promise, write half, then destroy the socket with no FIN.
            res.writeHead(200, { "Content-Length": String(meta.size) });
            res.write(Buffer.alloc(Math.floor(meta.size / 2), 1));
            return req.socket.destroy();
          }
        }
        res.writeHead(200, { "Content-Length": String(meta.size) });
        return res.end(Buffer.alloc(meta.size, 1));
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;
    const extractRoot = fs.mkdtempSync(path.join(os.tmpdir(), "retry-drop-"));
    const progressSnapshots = [];

    const result = await materializeS3Tree({
      manifestUrl: `http://127.0.0.1:${port}/manifest`,
      extractRoot,
      timeoutMs: 5000,
      bearerToken: "t",
      jobId: "job-drop",
      downloadMaxAttempts: 4,
      downloadRetryBaseMs: 5,
      onProgress: (p) => progressSnapshots.push(p),
    });

    assert.equal(result.fileCount, 2, "the job succeeds despite one dropped connection");
    assert.equal(fs.statSync(path.join(extractRoot, "a.bin")).size, 30_000);
    assert.equal(fs.statSync(path.join(extractRoot, "b.bin")).size, 30_000, "b.bin fully recovered after retry");
    assert.equal(requestsForB, 2, "b.bin was requested twice: dropped, then retried");

    // The retry must rewind, not double-count: bytes_done must never exceed the true total,
    // even though the failed half-attempt on b.bin reported partial progress before dying.
    const maxBytesDone = Math.max(...progressSnapshots.map((p) => p.bytes_done || 0));
    assert.ok(maxBytesDone <= 60_000, `bytes_done must never exceed 60000, saw ${maxBytesDone}`);

    server.close();
    fs.rmSync(extractRoot, { recursive: true, force: true });
  }

  // --- integration: a permanently broken link still fails the job (not an infinite hang) -----

  {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname.endsWith("/manifest")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ files: [{ name: "x.bin", size_bytes: 1000 }] }));
      }
      req.socket.destroy(); // every object request just dies
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;
    const extractRoot = fs.mkdtempSync(path.join(os.tmpdir(), "retry-dead-"));

    const startedAt = Date.now();
    await assert.rejects(
      () =>
        materializeS3Tree({
          manifestUrl: `http://127.0.0.1:${port}/manifest`,
          extractRoot,
          timeoutMs: 2000,
          bearerToken: "t",
          jobId: "job-dead-link",
          downloadMaxAttempts: 3,
          downloadRetryBaseMs: 5,
        }),
      "a permanently dead link must eventually fail, not hang forever",
    );
    assert.ok(Date.now() - startedAt < 5000, "gives up within a bounded time, not indefinitely");

    server.close();
    fs.rmSync(extractRoot, { recursive: true, force: true });
  }

  console.log("downloadRetry.test.js: all assertions passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
