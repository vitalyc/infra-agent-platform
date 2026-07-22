const assert = require("node:assert/strict");
const path = require("node:path");
const metricEpisodes = require(path.join(__dirname, "..", "src", "metricEpisodes"));

function makeRec(overrides = {}) {
  return {
    agent_id: "i-test",
    host_status: {
      system: {
        cpu_percent: 50,
        memory: { total_bytes: 1000, used_bytes: 400 },
        collected_at: new Date().toISOString(),
      },
    },
    service_instances: [
      {
        service_type: "AppA",
        instance_key: "/a",
        pid: 10,
        status: "live",
        process_metrics: { cpu_percent: 80, memory_bytes: 200 * 1024 * 1024 },
        counters: { requests_per_minute: 100 },
      },
      {
        service_type: "AppB",
        instance_key: "/b",
        pid: 11,
        status: "live",
        process_metrics: { cpu_percent: 20, memory_bytes: 50 * 1024 * 1024 },
        counters: {},
      },
    ],
    ...overrides,
  };
}

{
  const rec = makeRec();
  const t0 = Date.parse("2026-07-14T02:00:00.000Z");
  metricEpisodes.processHostMetrics(rec, { nowMs: t0, nowIso: new Date(t0).toISOString() });
  assert.equal(rec.metrics_peaks.cpu_percent, 50);
  assert.equal(rec.metric_events.length, 0);

  rec.host_status.system.cpu_percent = 95;
  metricEpisodes.processHostMetrics(rec, { nowMs: t0 + 5000, nowIso: new Date(t0 + 5000).toISOString() });
  assert.equal(rec.metric_events.length, 0, "need 2 consecutive above threshold");

  rec.host_status.system.cpu_percent = 96;
  metricEpisodes.processHostMetrics(rec, { nowMs: t0 + 10000, nowIso: new Date(t0 + 10000).toISOString() });
  assert.equal(rec.metric_events.length, 1);
  assert.equal(rec.metric_events[0].kind, "cpu");
  assert.equal(rec.metric_events[0].ended_at, null);
  assert.equal(rec.metric_events[0].top_services[0].service_type, "AppA");
  assert.equal(rec.metric_events[0].top_services[0].counters.requests_per_minute, 100);
  assert.equal(rec.metrics_peaks.cpu_percent, 96);
  assert.ok(rec.metrics_peaks.cpu_at);
  assert.equal(rec.metrics_peaks.cpu_top[0].service_type, "AppA");
}

{
  const rec = makeRec({
    host_status: {
      system: {
        cpu_percent: 10,
        memory: { total_bytes: 1000, used_bytes: 960 },
      },
    },
  });
  const t0 = Date.parse("2026-07-14T03:00:00.000Z");
  metricEpisodes.processHostMetrics(rec, { nowMs: t0, nowIso: new Date(t0).toISOString() });
  metricEpisodes.processHostMetrics(rec, { nowMs: t0 + 5000, nowIso: new Date(t0 + 5000).toISOString() });
  assert.equal(rec.metric_events.length, 1);
  assert.equal(rec.metric_events[0].kind, "memory");
  assert.equal(rec.metric_events[0].max_value, 96);

  // peak only updates when strictly greater
  const peakAt = rec.metrics_peaks.memory_at;
  rec.host_status.system.memory.used_bytes = 950;
  metricEpisodes.processHostMetrics(rec, { nowMs: t0 + 10000, nowIso: new Date(t0 + 10000).toISOString() });
  assert.equal(rec.metrics_peaks.memory_percent, 96);
  assert.equal(rec.metrics_peaks.memory_at, peakAt);

  rec.host_status.system.memory.used_bytes = 990;
  metricEpisodes.processHostMetrics(rec, { nowMs: t0 + 15000, nowIso: new Date(t0 + 15000).toISOString() });
  assert.equal(rec.metrics_peaks.memory_percent, 99);
  assert.notEqual(rec.metrics_peaks.memory_at, peakAt);
  assert.equal(rec.metric_events[0].max_value, 99);
}

{
  const rec = makeRec({
    host_status: { system: { cpu_percent: 95, memory: { total_bytes: 1000, used_bytes: 100 } } },
  });
  const t0 = Date.parse("2026-07-14T04:00:00.000Z");
  metricEpisodes.processHostMetrics(rec, { nowMs: t0, nowIso: new Date(t0).toISOString() });
  metricEpisodes.processHostMetrics(rec, { nowMs: t0 + 5000, nowIso: new Date(t0 + 5000).toISOString() });
  assert.equal(rec.metric_events[0].ended_at, null);

  rec.host_status.system.cpu_percent = 10;
  metricEpisodes.processHostMetrics(rec, { nowMs: t0 + 10000, nowIso: new Date(t0 + 10000).toISOString() });
  assert.equal(rec.metric_events[0].ended_at, null, "need 2 below to close");
  metricEpisodes.processHostMetrics(rec, { nowMs: t0 + 15000, nowIso: new Date(t0 + 15000).toISOString() });
  assert.ok(rec.metric_events[0].ended_at);
}

{
  const events = [
    { id: "1", started_at: new Date(Date.now() - 1000).toISOString(), ended_at: null },
    { id: "2", started_at: new Date(Date.now() - 48 * 3600 * 1000).toISOString(), ended_at: new Date().toISOString() },
  ];
  const counts = metricEpisodes.alertCounts(events);
  assert.equal(counts.open, 1);
  assert.equal(counts.last_24h, 1);
}

{
  const trimmed = metricEpisodes.trimRing(
    Array.from({ length: 60 }, (_, i) => ({
      id: String(i),
      started_at: new Date(Date.now() - i * 1000).toISOString(),
    })),
  );
  assert.equal(trimmed.length, metricEpisodes.RING_MAX);
}

{
  // Custom thresholds via opts (e.g. lowered for testing via env).
  const rec = makeRec({
    host_status: { system: { cpu_percent: 55, memory: { total_bytes: 1000, used_bytes: 400 } } },
  });
  const t0 = Date.parse("2026-07-14T05:00:00.000Z");
  metricEpisodes.processHostMetrics(rec, {
    nowMs: t0,
    nowIso: new Date(t0).toISOString(),
    cpuThreshold: 50,
    memThreshold: 80,
  });
  metricEpisodes.processHostMetrics(rec, {
    nowMs: t0 + 5000,
    nowIso: new Date(t0 + 5000).toISOString(),
    cpuThreshold: 50,
    memThreshold: 80,
  });
  assert.equal(rec.metric_events.length, 1);
  assert.equal(rec.metric_events[0].kind, "cpu");
  assert.equal(rec.metric_events[0].max_value, 55);
}

console.log("metricEpisodes tests ok");
