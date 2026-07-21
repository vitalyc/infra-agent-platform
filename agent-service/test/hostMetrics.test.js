const test = require("node:test");
const assert = require("node:assert/strict");
const { computeCpuPercentFromDelta, sampleOsCpuTimes } = require("../src/hostMetrics");

test("computeCpuPercentFromDelta returns null without previous sample", () => {
  assert.equal(computeCpuPercentFromDelta(null, { idle: 100, total: 200 }), null);
});

test("computeCpuPercentFromDelta returns null when totals do not advance", () => {
  const prev = { idle: 100, total: 200 };
  assert.equal(computeCpuPercentFromDelta(prev, { idle: 100, total: 200 }), null);
});

test("computeCpuPercentFromDelta computes busy percentage", () => {
  const prev = { idle: 800, total: 1000 };
  const sample = { idle: 909, total: 1200 };
  assert.equal(computeCpuPercentFromDelta(prev, sample), 45.5);
});

test("sampleOsCpuTimes returns idle/total counters", () => {
  const sample = sampleOsCpuTimes();
  assert.ok(sample);
  assert.ok(Number.isFinite(sample.idle));
  assert.ok(Number.isFinite(sample.total));
  assert.ok(sample.total >= sample.idle);
});
