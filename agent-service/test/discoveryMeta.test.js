const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildDiscovery,
  alignDiscoveryTags,
  resolveDiscoveryForInstance,
  inferSource,
} = require("../src/discoveryMeta");

test("inferSource prefers explicit source", () => {
  assert.equal(inferSource({ source: "pm2" }, {}), "pm2");
});

test("inferSource falls back to discovery_mode tag", () => {
  assert.equal(inferSource({}, { discovery_mode: "process_scan" }), "process_scan");
});

test("buildDiscovery for pm2 includes cwd and pm2_name", () => {
  const d = buildDiscovery({
    raw: { source: "pm2", method: "pm2_jlist", by: "agent-service" },
    cwd: "C:\\ProgramData\\jobber",
    pm2Name: "jobber-clips",
    pmId: 3,
    agentId: "i-abc",
    observedAt: "2026-07-14T00:00:00.000Z",
  });
  assert.equal(d.source, "pm2");
  assert.equal(d.method, "pm2_jlist");
  assert.equal(d.cwd, "C:\\ProgramData\\jobber");
  assert.equal(d.pm2_name, "jobber-clips");
  assert.equal(d.pm_id, 3);
  assert.equal(d.by, "agent-service");
});

test("buildDiscovery for process_scan uses executable", () => {
  const d = buildDiscovery({
    raw: { source: "process_scan", method: "win32_process_scan" },
    executable: "C:\\Program Files\\nodejs\\node.exe",
    instanceKey: "C:\\Program Files\\nodejs\\node.exe",
    discoveredProcessName: "node.exe",
  });
  assert.equal(d.source, "process_scan");
  assert.equal(d.executable, "C:\\Program Files\\nodejs\\node.exe");
  assert.equal(d.discovered_process_name, "node.exe");
});

test("resolveDiscoveryForInstance defaults app_register", () => {
  const d = resolveDiscoveryForInstance(
    { tags: {}, install_root: "C:\\apps\\foo" },
    "C:\\apps\\foo",
    "agent-1",
  );
  assert.equal(d.source, "app_register");
  assert.equal(d.method, "app_heartbeat");
  assert.equal(d.by, "app");
  assert.equal(d.cwd, "C:\\apps\\foo");
});

test("alignDiscoveryTags fills discovery_mode and integration", () => {
  const tags = alignDiscoveryTags({}, { source: "pm2", pm2_name: "x" });
  assert.equal(tags.discovery_mode, "pm2");
  assert.equal(tags.integration, "pm2_only");
  assert.equal(tags.pm2_name, "x");
});
