const assert = require("node:assert/strict");
const path = require("node:path");
const { createProgressReporter, formatBytes } = require(
  path.join(__dirname, "..", "src", "packageCommandJobRunner"),
);

// --- formatBytes ----------------------------------------------------------

assert.equal(formatBytes(0), "0 B");
assert.equal(formatBytes(512), "512 B");
assert.equal(formatBytes(1024), "1 KB");
assert.equal(formatBytes(1024 * 1024 * 1.5), "1.5 MB");
assert.equal(formatBytes(1024 * 1024 * 1024 * 4), "4 GB");
assert.equal(formatBytes(-1), "?");
assert.equal(formatBytes("nope"), "?");

// --- throttling -----------------------------------------------------------

{
  // Progress fires per network chunk; only a fraction may reach the control plane.
  const sent = [];
  const report = createProgressReporter((s) => sent.push(s), 3000);

  // 500 chunks in the same tick, as a fast local transfer would produce.
  for (let i = 1; i <= 500; i++) {
    report({ bytes_done: i * 1000, bytes_total: 500_000, files_done: 0, files_total: 1 });
  }
  assert.equal(sent.length, 1, `expected 1 throttled send for 500 chunks, got ${sent.length}`);
  assert.equal(sent[0].bytes_done, 1000, "first snapshot is sent immediately");
}

{
  // force=true must bypass the interval (used on each completed file).
  const sent = [];
  const report = createProgressReporter((s) => sent.push(s), 3000);
  report({ bytes_done: 1, bytes_total: 10 });
  report({ bytes_done: 2, bytes_total: 10 });
  report({ bytes_done: 10, bytes_total: 10 }, true);
  assert.equal(sent.length, 2, "throttled call dropped, forced call delivered");
  assert.equal(sent[sent.length - 1].bytes_done, 10);
}

{
  // Snapshots are enriched, and the fields the UI needs are always present.
  const sent = [];
  const report = createProgressReporter((s) => sent.push(s), 0);
  report({ bytes_done: 100, bytes_total: 1000, current_file: "a.bin" }, true);
  const s = sent[0];
  assert.ok("rate_bytes_per_sec" in s, "rate present");
  assert.ok("eta_seconds" in s, "eta present");
  assert.ok("elapsed_seconds" in s, "elapsed present");
  assert.equal(s.current_file, "a.bin", "caller fields pass through");
  assert.equal(s.bytes_total, 1000);
}

{
  // Rate/ETA need a real time window; with no elapsed time they must stay null rather
  // than reporting an absurd instantaneous rate.
  const sent = [];
  const report = createProgressReporter((s) => sent.push(s), 0);
  report({ bytes_done: 1_000_000_000, bytes_total: 2_000_000_000 }, true);
  assert.equal(sent[0].rate_bytes_per_sec, null, "no rate before a measurable window");
  assert.equal(sent[0].eta_seconds, null, "no ETA before a rate exists");
}

// --- rate and ETA over a real elapsed window ------------------------------

(async () => {
  const sent = [];
  const report = createProgressReporter((s) => sent.push(s), 0);
  report({ bytes_done: 0, bytes_total: 10_000_000 }, true);
  await new Promise((r) => setTimeout(r, 1100));
  // ~1 MB transferred in ~1.1s => rate should be in the ballpark of 1 MB/s.
  report({ bytes_done: 1_000_000, bytes_total: 10_000_000 }, true);

  const last = sent[sent.length - 1];
  assert.ok(last.rate_bytes_per_sec > 100_000, `rate should be measurable, got ${last.rate_bytes_per_sec}`);
  assert.ok(last.eta_seconds != null && last.eta_seconds > 0, "ETA computed once a rate exists");
  assert.ok(last.elapsed_seconds >= 1, "elapsed tracked");

  console.log("progressReporter.test.js: all assertions passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
