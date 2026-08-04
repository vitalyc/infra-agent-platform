/**
 * Integration test for the s3_tree download path against a stub control plane.
 *
 * Covers the failure this was written for: a multi-file download that reports nothing while
 * it runs, so a healthy transfer looks identical to a hung one.
 */
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { materializeS3Tree, createProgressReporter } = require(
  path.join(__dirname, "..", "src", "packageCommandJobRunner"),
);

const FILES = [
  { name: "InjectoSetup.exe", size: 300_000 },
  { name: "patch_1.2.3.exe", size: 120_000 },
  { name: "readme.txt", size: 1_000 },
];

/** Stub control plane: /manifest + /objects/{name}, streaming in small chunks. */
function startStub({ chunkDelayMs = 0, truncate = null } = {}) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname.endsWith("/manifest")) {
      const body = JSON.stringify({
        kind: "s3_tree",
        source: "installator_version",
        name: "Cudasnyk",
        file_count: FILES.length,
        files: FILES.map((f) => ({ name: f.name, size_bytes: f.size, etag: "x" })),
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(body);
    }
    const m = url.pathname.match(/\/objects\/([^/]+)$/);
    if (m) {
      const name = decodeURIComponent(m[1]);
      const meta = FILES.find((f) => f.name === name);
      if (!meta) {
        res.writeHead(404);
        return res.end("no");
      }
      const total = truncate === name ? Math.floor(meta.size / 2) : meta.size;
      res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": String(total) });
      const chunk = Buffer.alloc(10_000, 1);
      let written = 0;
      const pump = () => {
        while (written < total) {
          const n = Math.min(chunk.length, total - written);
          written += n;
          const ok = res.write(chunk.subarray(0, n));
          if (chunkDelayMs > 0) return setTimeout(pump, chunkDelayMs);
          if (!ok) return res.once("drain", pump);
        }
        res.end();
      };
      pump();
      return;
    }
    res.writeHead(404);
    res.end("no");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function tmpRoot(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `s3tree-${tag}-`));
}

(async () => {
  // --- happy path: files land on disk, progress is reported, log lines emitted ---
  {
    const { server, port } = await startStub();
    const extractRoot = tmpRoot("ok");
    const snapshots = [];
    const logLines = [];
    const report = createProgressReporter((s) => snapshots.push(s), 0);

    const result = await materializeS3Tree({
      manifestUrl: `http://127.0.0.1:${port}/api/v1/agents/A/installator/versions/Cudasnyk/manifest`,
      extractRoot,
      timeoutMs: 10_000,
      bearerToken: "t",
      jobId: "job-test",
      onProgress: report,
      onFileDone: async (line) => logLines.push(line),
    });

    assert.equal(result.fileCount, 3, "all files reported");
    assert.equal(result.bytesTotal, 421_000, "totals summed from manifest");

    for (const f of FILES) {
      const st = fs.statSync(path.join(extractRoot, f.name));
      assert.equal(st.size, f.size, `${f.name} fully written`);
    }

    assert.ok(snapshots.length >= 4, `expected several progress snapshots, got ${snapshots.length}`);

    const byteSeries = snapshots.map((s) => s.bytes_done);
    for (let i = 1; i < byteSeries.length; i++) {
      assert.ok(byteSeries[i] >= byteSeries[i - 1], "bytes_done must never go backwards");
    }
    assert.equal(byteSeries[byteSeries.length - 1], 421_000, "final snapshot equals total");

    const last = snapshots[snapshots.length - 1];
    assert.equal(last.files_done, 3);
    assert.equal(last.files_total, 3);
    assert.equal(last.bytes_total, 421_000);

    // Every snapshot must carry what the UI needs to draw a bar.
    for (const s of snapshots) {
      assert.ok(s.bytes_total != null, "bytes_total present for percentage");
      assert.ok(s.files_total != null, "files_total present");
    }

    assert.equal(logLines.length, 3, "one log line per completed file");
    assert.match(logLines[0], /1\/3 InjectoSetup\.exe/, "log line names the file and position");
    assert.ok(
      logLines.every((l) => l.endsWith("\n")),
      "log lines are newline-terminated for the job console",
    );

    server.close();
    fs.rmSync(extractRoot, { recursive: true, force: true });
  }

  // --- deadline: a slow transfer is aborted instead of hanging forever ---
  {
    const { server, port } = await startStub({ chunkDelayMs: 30 });
    const extractRoot = tmpRoot("deadline");
    let calls = 0;
    const startedAt = Date.now();

    await assert.rejects(
      () =>
        materializeS3Tree({
          manifestUrl: `http://127.0.0.1:${port}/api/v1/agents/A/installator/versions/Cudasnyk/manifest`,
          extractRoot,
          timeoutMs: 10_000,
          bearerToken: "t",
          jobId: "job-deadline",
          checkDeadline: () => {
            calls += 1;
            if (Date.now() - startedAt > 400) {
              const e = new Error("download_deadline_exceeded_1s");
              e.code = "download_deadline_exceeded";
              throw e;
            }
          },
        }),
      /download_deadline_exceeded/,
      "deadline must abort the transfer",
    );
    assert.ok(calls > 1, "deadline is checked repeatedly during transfer, not once");
    assert.ok(Date.now() - startedAt < 8000, "aborted early rather than running to completion");

    server.close();
    fs.rmSync(extractRoot, { recursive: true, force: true });
  }

  // --- integrity: a short file is rejected, not silently accepted ---
  {
    const { server, port } = await startStub({ truncate: "patch_1.2.3.exe" });
    const extractRoot = tmpRoot("short");

    await assert.rejects(
      () =>
        materializeS3Tree({
          manifestUrl: `http://127.0.0.1:${port}/api/v1/agents/A/installator/versions/Cudasnyk/manifest`,
          extractRoot,
          timeoutMs: 10_000,
          bearerToken: "t",
          jobId: "job-short",
        }),
      /download_incomplete|size_mismatch/,
      "a truncated object must fail the step",
    );

    server.close();
    fs.rmSync(extractRoot, { recursive: true, force: true });
  }

  console.log("s3TreeProgress.test.js: all assertions passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
