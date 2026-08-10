/**
 * Regression test for the bug reported from job-45: a large s3_tree download failed with a
 * 401 partway through (file 19 of 34), while every other request around it (state/log/progress
 * posts) kept succeeding. Root cause: materializeS3Tree/fetchBinary/downloadToFile were called
 * with `bearerToken: getToken()` — a snapshot taken once before a multi-minute, multi-file loop
 * — while the agent's control_token rotates on its own independent heartbeat timer and the old
 * token is invalidated the instant a new one is issued (no grace period). The fix: pass the
 * live getter through and resolve it fresh per request, plus retry once on 401.
 */
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { materializeS3Tree, fetchBinary, downloadToFile } = require(
  path.join(__dirname, "..", "src", "packageCommandJobRunner"),
);

const FILES = [
  { name: "a.bin", size: 20_000 },
  { name: "b.bin", size: 20_000 },
  { name: "c.bin", size: 20_000 },
];

/** A control plane stub whose valid token changes exactly once, mid-transfer — simulating the
 * independent heartbeat loop rotating control_token while a download is in flight. */
function startRotatingStub({ rotateAfterRequests }) {
  let validToken = "token-v1";
  let requestCount = 0;
  const rejected401 = [];

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const auth = req.headers.authorization || "";
    const presented = auth.replace(/^Bearer\s+/i, "");

    if (url.pathname.endsWith("/manifest")) {
      requestCount += 1;
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ files: FILES.map((f) => ({ name: f.name, size_bytes: f.size })) }));
    }

    const m = url.pathname.match(/\/objects\/([^/]+)$/);
    if (m) {
      requestCount += 1;
      if (requestCount === rotateAfterRequests) {
        // Simulate the heartbeat loop rotating the token right now, independent of this request.
        validToken = "token-v2";
      }
      if (presented !== validToken) {
        rejected401.push({ file: m[1], presented, wanted: validToken, requestCount });
        res.writeHead(401, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "unauthorized" }));
      }
      const meta = FILES.find((f) => f.name === decodeURIComponent(m[1]));
      res.writeHead(200, { "Content-Length": String(meta.size) });
      return res.end(Buffer.alloc(meta.size, 9));
    }

    res.writeHead(404);
    res.end();
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, port: server.address().port, rejected401, getToken: () => validToken }),
    );
  });
}

(async () => {
  // --- the actual regression: rotation mid-loop must NOT fail the job when a live getter is used ---
  {
    const { server, port, rejected401, getToken } = await startRotatingStub({ rotateAfterRequests: 3 });
    const extractRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rotate-ok-"));

    const result = await materializeS3Tree({
      manifestUrl: `http://127.0.0.1:${port}/manifest`,
      extractRoot,
      timeoutMs: 5000,
      bearerToken: getToken, // the fix: pass the getter, not getToken()
      jobId: "job-rotate-ok",
    });

    assert.equal(result.fileCount, 3, "all files present despite mid-transfer rotation");
    for (const f of FILES) {
      assert.equal(fs.statSync(path.join(extractRoot, f.name)).size, f.size, `${f.name} fully downloaded`);
    }
    assert.ok(rejected401.length >= 1, "the rotation did cause at least one 401 internally");
    console.log(`  rotation triggered ${rejected401.length} transient 401(s), all recovered via retry`);

    server.close();
    fs.rmSync(extractRoot, { recursive: true, force: true });
  }

  // --- the pre-fix behavior: a STATIC token snapshot must still fail once rotation happens ---
  // (proves the test actually exercises the bug, not just a server that never rejects)
  {
    const { server, port, getToken } = await startRotatingStub({ rotateAfterRequests: 3 });
    const extractRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rotate-static-"));
    const snapshot = getToken(); // old call pattern: bearerToken: getToken()

    await assert.rejects(
      () =>
        materializeS3Tree({
          manifestUrl: `http://127.0.0.1:${port}/manifest`,
          extractRoot,
          timeoutMs: 5000,
          bearerToken: snapshot, // a plain string can never recover once it goes stale
          jobId: "job-rotate-static",
        }),
      /download_http_401/,
      "a captured token snapshot must fail once the control plane rotates mid-transfer",
    );

    server.close();
    fs.rmSync(extractRoot, { recursive: true, force: true });
  }

  // --- unit-level: fetchBinary and downloadToFile each recover from a single 401 with a getter ---
  {
    let serveToken = "old";
    const server = http.createServer((req, res) => {
      const presented = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
      if (presented !== "new") {
        serveToken = "new"; // pretend rotation happens as a side effect of the first attempt
        res.writeHead(401);
        return res.end();
      }
      res.writeHead(200, { "Content-Length": "5" });
      res.end("hello");
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;

    let calls = 0;
    const getToken = () => {
      calls += 1;
      return calls === 1 ? "old" : "new";
    };
    const buf = await fetchBinary(`http://127.0.0.1:${port}/x`, 5000, getToken);
    assert.equal(buf.toString(), "hello", "fetchBinary recovers from one 401 via retry");
    assert.ok(calls >= 2, "token getter was called again for the retry");
    server.close();
    void serveToken;
  }

  {
    const server = http.createServer((req, res) => {
      const presented = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
      if (presented !== "new") {
        res.writeHead(401);
        return res.end();
      }
      res.writeHead(200, { "Content-Length": "5" });
      res.end("hello");
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;
    const extractRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dlfile-"));
    const dest = path.join(extractRoot, "out.bin");

    let calls = 0;
    const getToken = () => {
      calls += 1;
      return calls === 1 ? "old" : "new";
    };
    const size = await downloadToFile(`http://127.0.0.1:${port}/x`, dest, 5000, getToken);
    assert.equal(size, 5, "downloadToFile recovers from one 401 via retry");
    assert.equal(fs.readFileSync(dest, "utf8"), "hello");
    server.close();
    fs.rmSync(extractRoot, { recursive: true, force: true });
  }

  // --- a plain string token must NOT retry (no live source to refresh from) ---
  {
    const server = http.createServer((_req, res) => {
      res.writeHead(401);
      res.end();
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;
    await assert.rejects(
      () => fetchBinary(`http://127.0.0.1:${port}/x`, 5000, "static-token"),
      /download_http_401/,
      "a fixed string is never retried — there is nothing fresher to fetch",
    );
    server.close();
  }

  console.log("tokenRotationDuringDownload.test.js: all assertions passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
