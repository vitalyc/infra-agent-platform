const test = require("node:test");
const assert = require("node:assert/strict");
const { extractAxmCounters, normalizePm2Process, buildPm2SpawnOpts, execPm2Jlist } = require("../src/pm2Client");
const { buildPm2Counters, mergePm2Counters } = require("../src/pm2Discovery");

const SAMPLE_AXM = {
  HTTP: { value: 12.4, type: "internal/http/meter", unit: "req/min" },
  "HTTP P95 Latency": { value: 45.678, type: "internal/http/histogram", unit: "ms" },
  "HTTP Mean Latency": { value: 12.1, type: "internal/http/histogram", unit: "ms" },
  "Used Heap Size": { value: 32.55, type: "internal/v8/heap/used", unit: "MiB" },
  "Heap Usage": { value: 61.23, type: "internal/v8/heap/usage", unit: "%" },
  "Heap Size": { value: 53.1, type: "internal/v8/heap/total", unit: "MiB" },
  "Event Loop Latency p95": { value: 1.234, type: "internal/libuv/latency/p95", unit: "ms" },
  "Event Loop Latency": { value: 0.4, type: "internal/libuv/latency", unit: "ms" },
  "Active handles": { value: 8, type: "internal/libuv/handles" },
  "Active requests": { value: 1, type: "internal/libuv/requests" },
};

test("extractAxmCounters maps the useful probes and ignores the rest", () => {
  assert.deepEqual(extractAxmCounters(SAMPLE_AXM), {
    pm2_http_rpm: 12.4,
    pm2_http_p95_ms: 45.68,
    pm2_heap_used_mb: 32.6,
    pm2_heap_usage_pct: 61.2,
    pm2_loop_p95_ms: 1.23,
  });
});

test("extractAxmCounters skips N/A and missing monitor", () => {
  assert.deepEqual(extractAxmCounters(null), {});
  assert.deepEqual(
    extractAxmCounters({
      HTTP: { value: "N/A", type: "internal/http/meter" },
      "HTTP P95 Latency": { value: null },
      "Used Heap Size": { value: 10 },
    }),
    { pm2_heap_used_mb: 10 },
  );
});

test("extractAxmCounters matches type when the display name differs", () => {
  assert.deepEqual(
    extractAxmCounters({
      "HTTP req/min": { value: 3, type: "internal/http/meter" },
    }),
    { pm2_http_rpm: 3 },
  );
});

test("normalizePm2Process flattens axm_monitor into axm_counters", () => {
  const proc = normalizePm2Process({
    name: "api",
    pm_id: 1,
    pid: 4242,
    monit: { cpu: 2, memory: 50_000_000 },
    pm2_env: {
      name: "api",
      pm_cwd: "C:\\apps\\api",
      status: "online",
      axm_monitor: SAMPLE_AXM,
    },
  });
  assert.equal(proc.axm_counters.pm2_http_rpm, 12.4);
  assert.equal(proc.axm_counters.pm2_loop_p95_ms, 1.23);
  assert.equal(proc.axm_counters.pm2_http_mean_ms, undefined);
});

test("buildPm2Counters merges axm fields onto existing pm2 counters", () => {
  const counters = buildPm2Counters({
    pm_id: 2,
    status: "online",
    restart_time: 4,
    unstable_restarts: 0,
    monit: { cpu: 11, memory: 99 },
    pm_uptime: 1000,
    axm_counters: { pm2_http_rpm: 5, pm2_loop_p95_ms: 2.5 },
  });
  assert.equal(counters.pm2_cpu, 11);
  assert.equal(counters.pm2_http_rpm, 5);
  assert.equal(counters.pm2_loop_p95_ms, 2.5);
});

test("mergePm2Counters drops stale axm keys when this tick has no probe", () => {
  const merged = mergePm2Counters(
    { requests_per_minute: 9, pm2_http_p95_ms: 80, pm2_cpu: 1 },
    { pm2_cpu: 3, pm2_http_rpm: 4 },
  );
  assert.equal(merged.requests_per_minute, 9);
  assert.equal(merged.pm2_cpu, 3);
  assert.equal(merged.pm2_http_rpm, 4);
  assert.equal(merged.pm2_http_p95_ms, undefined);
});

test("buildPm2SpawnOpts uses a shell on Windows so .cmd does not EINVAL", () => {
  const opts = buildPm2SpawnOpts({ timeout: 1000 });
  assert.equal(opts.windowsHide, true);
  assert.equal(opts.timeout, 1000);
  if (process.platform === "win32") assert.equal(opts.shell, true);
});

test("execPm2Jlist returns processes when local PM2 is available", async () => {
  const result = await execPm2Jlist();
  if (!result.ok) {
    assert.match(String(result.error || ""), /not found|ENOENT/i);
    return;
  }
  assert.ok(Array.isArray(result.processes));
});
