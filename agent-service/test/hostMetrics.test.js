const test = require("node:test");
const assert = require("node:assert/strict");
const {
  computeCpuPercentFromDelta,
  sampleOsCpuTimes,
  collectLocalNetworkInterfaces,
  parseAnyDeskId,
} = require("../src/hostMetrics");
const { macKey } = require("../src/macAddress");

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

test("parseAnyDeskId reads ad.anynet.id and ignores spaces", () => {
  assert.equal(parseAnyDeskId("ad.anynet.id=123456789\n"), "123456789");
  assert.equal(parseAnyDeskId("ad.anynet.id=123 456 789\r\n"), "123456789");
  assert.equal(parseAnyDeskId("other=1\n"), null);
});

test("collectLocalNetworkInterfaces includes macs and per-interface mac", () => {
  const net = collectLocalNetworkInterfaces();
  assert.ok(Array.isArray(net.interfaces));
  assert.ok(Array.isArray(net.macs));
  for (const row of net.interfaces) {
    assert.ok(row.interface);
    assert.ok(row.address);
    if (row.mac != null) {
      assert.match(row.mac, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/);
    }
  }
  for (const mac of net.macs) {
    assert.match(mac, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/);
    assert.ok(macKey(mac));
  }
});
