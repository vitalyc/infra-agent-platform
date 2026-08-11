const test = require("node:test");
const assert = require("node:assert/strict");
const { findCorrelatedRecord, dropSamePidOrphans, resolveInstanceKey, resolvePm2InventoryIdentity } = require("../src/pm2Discovery");
const { applyServiceOverlay, mergeLogTargets } = require("../src/inventoryMerge");
const { configFileName, normalizeOverlay } = require("../src/serviceConfigStore");
const { InMemoryInventoryStore } = require("../src/store");

test("resolveInstanceKey uses cwd for single instance", () => {
  assert.equal(resolveInstanceKey({ cwd: "C:\\app", instances: 1, exec_mode: "fork_mode" }), "C:\\app");
});

test("resolveInstanceKey adds inst suffix for cluster", () => {
  assert.equal(
    resolveInstanceKey({
      cwd: "/opt/app",
      instances: 4,
      exec_mode: "cluster_mode",
      node_app_instance: 2,
      pm_id: 9,
    }),
    "/opt/app:inst2",
  );
});

test("findCorrelatedRecord matches by pid for app_register", () => {
  const snapshot = [
    {
      service_type: "RenderBox",
      instance_key: "C:\\rb",
      pid: 4242,
      meta: { tags: {} },
    },
  ];
  const hit = findCorrelatedRecord(snapshot, { name: "other", pid: 4242, cwd: "C:\\else" });
  assert.equal(hit.service_type, "RenderBox");
});

test("findCorrelatedRecord matches by pid across pid types", () => {
  const snapshot = [
    {
      service_type: "RenderBox",
      instance_key: "C:\\rb",
      pid: "4242",
      meta: { tags: {} },
    },
  ];
  const hit = findCorrelatedRecord(snapshot, { name: "other", pid: 4242, cwd: "C:\\else" });
  assert.equal(hit.service_type, "RenderBox");
});

test("findCorrelatedRecord does not adopt process_scan by pid", () => {
  const snapshot = [
    {
      service_type: "jobber-tmp",
      instance_key: "C:\\Program Files\\nodejs\\node.exe",
      pid: 8868,
      meta: {
        tags: { discovery_mode: "process_scan", integration: "process_scan" },
        discovery: { source: "process_scan", method: "win32_process_scan" },
      },
    },
  ];
  const hit = findCorrelatedRecord(snapshot, {
    name: "augmentor-jobber",
    pid: 8868,
    cwd: "C:\\ProgramData\\jobber",
  });
  assert.equal(hit, null);
});

test("findCorrelatedRecord prefers app_register over pm2 for same pid", () => {
  const snapshot = [
    {
      service_type: "augmentor-jobber",
      instance_key: "C:\\ProgramData\\jobber",
      pid: 8868,
      meta: {
        tags: { discovery_mode: "pm2", integration: "pm2_only", pm2_name: "augmentor-jobber" },
        discovery: { source: "pm2" },
      },
    },
    {
      service_type: "Jobber",
      instance_key: "C:\\ProgramData\\jobber",
      pid: 8868,
      meta: {
        tags: { discovery_mode: "app_register", integration: "agent_integrated" },
        discovery: { source: "app_register" },
      },
    },
  ];
  const hit = findCorrelatedRecord(snapshot, {
    name: "augmentor-jobber",
    pid: 8868,
    cwd: "C:\\ProgramData\\jobber",
  });
  assert.equal(hit.service_type, "Jobber");
});

test("findCorrelatedRecord matches pm2_name and cwd", () => {
  const snapshot = [
    {
      service_type: "RenderBox",
      instance_key: "C:\\rb",
      pid: 1,
      meta: { tags: { pm2_name: "renderbox" }, install_root: "C:\\rb" },
    },
  ];
  const hit = findCorrelatedRecord(snapshot, { name: "renderbox", pid: 99, cwd: "C:\\rb" });
  assert.equal(hit.service_type, "RenderBox");
});

test("dropSamePidOrphans removes process_scan duplicate for same pid", () => {
  const store = new InMemoryInventoryStore({});
  store.register({
    service_type: "jobber-tmp",
    instance_key: "C:\\Program Files\\nodejs\\node.exe",
    pid: 8868,
    tags: { discovery_mode: "process_scan", integration: "process_scan" },
    discovery: { source: "process_scan" },
  });
  store.register({
    service_type: "augmentor-jobber",
    instance_key: "C:\\ProgramData\\jobber",
    pid: 8868,
    tags: { discovery_mode: "pm2", integration: "pm2_only", pm2_name: "augmentor-jobber" },
    discovery: { source: "pm2" },
  });
  const snapshot = store.getInventorySnapshot();
  assert.equal(snapshot.length, 2);

  dropSamePidOrphans(
    store,
    snapshot,
    { service_type: "augmentor-jobber", instance_key: "C:\\ProgramData\\jobber" },
    8868,
  );

  const after = store.getInventorySnapshot();
  assert.equal(after.length, 1);
  assert.equal(after[0].service_type, "augmentor-jobber");
});

test("dropSamePidOrphans treats pid types as equal", () => {
  const store = new InMemoryInventoryStore({});
  store.register({
    service_type: "jobber-tmp",
    instance_key: "C:\\Program Files\\nodejs\\node.exe",
    pid: 8868,
    tags: { discovery_mode: "process_scan", integration: "process_scan" },
    discovery: { source: "process_scan" },
  });
  store.register({
    service_type: "augmentor-jobber",
    instance_key: "C:\\ProgramData\\jobber",
    pid: "8868",
    tags: { discovery_mode: "app_register", integration: "agent_integrated", pm2_name: "augmentor-jobber" },
    discovery: { source: "app_register" },
  });
  const snapshot = store.getInventorySnapshot();
  assert.equal(snapshot.length, 2);

  dropSamePidOrphans(
    store,
    snapshot,
    { service_type: "augmentor-jobber", instance_key: "C:\\ProgramData\\jobber" },
    8868,
  );

  const after = store.getInventorySnapshot();
  assert.equal(after.length, 1);
  assert.equal(after[0].service_type, "augmentor-jobber");
});

test("resolvePm2InventoryIdentity re-keys scan-adopted row to pm2 name", () => {
  const correlated = {
    service_type: "jobber-tmp",
    instance_key: "C:\\Program Files\\nodejs\\node.exe",
    pid: 8868,
    meta: {
      tags: { discovery_mode: "pm2", integration: "pm2_only", pm2_name: "augmentor-jobber" },
      discovery: { source: "pm2" },
      install_root: "C:\\ProgramData\\jobber",
    },
  };
  const identity = resolvePm2InventoryIdentity(correlated, {
    name: "augmentor-jobber",
    pid: 8868,
    cwd: "C:\\ProgramData\\jobber",
  });
  assert.equal(identity.service_type, "augmentor-jobber");
  assert.equal(identity.instance_key, "C:\\ProgramData\\jobber");
  assert.equal(identity.correlated, false);
});

test("resolvePm2InventoryIdentity keeps app_register identity", () => {
  const correlated = {
    service_type: "Jobber",
    instance_key: "C:\\ProgramData\\jobber",
    pid: 8868,
    meta: {
      tags: { discovery_mode: "app_register" },
      discovery: { source: "app_register" },
      install_root: "C:\\ProgramData\\jobber",
    },
  };
  const identity = resolvePm2InventoryIdentity(correlated, {
    name: "augmentor-jobber",
    pid: 8868,
    cwd: "C:\\ProgramData\\jobber",
  });
  assert.equal(identity.service_type, "Jobber");
  assert.equal(identity.correlated, true);
});

test("resolvePm2InventoryIdentity keeps agent_integrated app name when pm2 name differs", () => {
  const correlated = {
    service_type: "augmentor-jobber",
    instance_key: "C:\\ProgramData\\jobber",
    pid: 7664,
    meta: {
      tags: {
        discovery_mode: "app_register",
        integration: "agent_integrated",
        pm2_name: "jobber-clips",
        product: "augmentor",
        role: "jobber",
      },
      discovery: { source: "app_register", pm2_name: "jobber-clips" },
      install_root: "C:\\ProgramData\\jobber",
    },
  };
  const identity = resolvePm2InventoryIdentity(correlated, {
    name: "jobber-clips",
    pid: 7664,
    cwd: "C:\\ProgramData\\jobber",
  });
  assert.equal(identity.service_type, "augmentor-jobber");
  assert.equal(identity.instance_key, "C:\\ProgramData\\jobber");
  assert.equal(identity.correlated, true);
  assert.equal(identity.preserveAppDiscovery, true);
});

test("resolvePm2InventoryIdentity does not re-key app_register to pm2 process name", () => {
  const correlated = {
    service_type: "augmentor-jobber",
    instance_key: "C:\\ProgramData\\jobber",
    pid: 7664,
    meta: {
      tags: { discovery_mode: "app_register", product: "augmentor", role: "jobber" },
      discovery: { source: "app_register" },
      install_root: "C:\\ProgramData\\jobber",
    },
  };
  const identity = resolvePm2InventoryIdentity(correlated, {
    name: "jobber-clips",
    pid: 7664,
    cwd: "C:\\ProgramData\\jobber",
  });
  assert.equal(identity.service_type, "augmentor-jobber");
  assert.equal(identity.preserveAppDiscovery, true);
});

test("dropSamePidOrphans keeps app_register row", () => {
  const store = new InMemoryInventoryStore({});
  store.register({
    service_type: "Jobber",
    instance_key: "C:\\ProgramData\\jobber",
    pid: 100,
    tags: { discovery_mode: "app_register" },
    discovery: { source: "app_register" },
  });
  store.register({
    service_type: "augmentor-jobber",
    instance_key: "C:\\ProgramData\\jobber",
    pid: 100,
    tags: { discovery_mode: "pm2", integration: "pm2_only" },
    discovery: { source: "pm2" },
  });
  const snapshot = store.getInventorySnapshot();
  dropSamePidOrphans(
    store,
    snapshot,
    { service_type: "Jobber", instance_key: "C:\\ProgramData\\jobber" },
    100,
  );
  const after = store.getInventorySnapshot();
  assert.equal(after.length, 1);
  assert.equal(after[0].service_type, "Jobber");
});

test("dropSamePidOrphans removes fake pm2 alias tagged agent_integrated", () => {
  // Reproduces host: jobber-clips (pm2_jlist stamped as app_register) + augmentor-jobber (true app).
  const store = new InMemoryInventoryStore({});
  store.register({
    service_type: "jobber-clips",
    instance_key: "C:\\ProgramData\\jobber",
    pid: 2848,
    tags: {
      pm2_name: "jobber-clips",
      discovery_mode: "app_register",
      integration: "agent_integrated",
    },
    discovery: {
      source: "app_register",
      method: "pm2_jlist",
      by: "agent-service",
      pm2_name: "jobber-clips",
    },
  });
  store.register({
    service_type: "augmentor-jobber",
    instance_key: "C:\\ProgramData\\jobber",
    pid: 2848,
    tags: {
      product: "augmentor",
      role: "jobber",
      discovery_mode: "app_register",
      integration: "agent_integrated",
    },
    discovery: {
      source: "app_register",
      method: "app_heartbeat",
      by: "app",
    },
  });
  const snapshot = store.getInventorySnapshot();
  assert.equal(snapshot.length, 2);

  dropSamePidOrphans(
    store,
    snapshot,
    { service_type: "augmentor-jobber", instance_key: "C:\\ProgramData\\jobber" },
    2848,
  );

  const after = store.getInventorySnapshot();
  assert.equal(after.length, 1);
  assert.equal(after[0].service_type, "augmentor-jobber");
});

test("findCorrelatedRecord prefers true app over pm2_jlist alias", () => {
  const snapshot = [
    {
      service_type: "jobber-clips",
      instance_key: "C:\\ProgramData\\jobber",
      pid: 2848,
      meta: {
        tags: { discovery_mode: "app_register", integration: "agent_integrated", pm2_name: "jobber-clips" },
        discovery: { source: "app_register", method: "pm2_jlist", by: "agent-service" },
      },
    },
    {
      service_type: "augmentor-jobber",
      instance_key: "C:\\ProgramData\\jobber",
      pid: 2848,
      meta: {
        tags: { discovery_mode: "app_register", integration: "agent_integrated" },
        discovery: { source: "app_register", method: "app_heartbeat", by: "app" },
      },
    },
  ];
  const hit = findCorrelatedRecord(snapshot, {
    name: "jobber-clips",
    pid: 2848,
    cwd: "C:\\ProgramData\\jobber",
  });
  assert.equal(hit.service_type, "augmentor-jobber");
});

test("app register provenance overwrites same-PID pm2 alias", () => {
  const { ensureAppRegisterProvenance } = require("../src/discoveryMeta");
  const store = new InMemoryInventoryStore({});
  store.register({
    service_type: "jobber-clips",
    instance_key: "C:\\ProgramData\\jobber",
    pid: 2848,
    tags: { discovery_mode: "pm2", integration: "pm2_only", pm2_name: "jobber-clips" },
    discovery: { source: "pm2", method: "pm2_jlist", by: "agent-service" },
    log_targets: [{ kind: "file_glob", value: "C:\\pm2\\home\\logs\\jobber-clips-out.log" }],
  });

  const stamped = ensureAppRegisterProvenance({
    service_type: "augmentor-jobber",
    instance_key: "C:\\ProgramData\\jobber",
    pid: 2848,
    version: "0.0.0",
    tags: { product: "augmentor", role: "jobber" },
    log_targets: [{ kind: "file_glob", value: "C:\\ProgramData\\jobber\\logs\\*.log" }],
  });
  store.register(stamped);
  dropSamePidOrphans(
    store,
    store.getInventorySnapshot(),
    { service_type: stamped.service_type, instance_key: stamped.instance_key },
    stamped.pid,
  );

  const after = store.getInventorySnapshot();
  assert.equal(after.length, 1);
  assert.equal(after[0].service_type, "augmentor-jobber");
  assert.equal(after[0].meta.discovery.by, "app");
  assert.equal(after[0].meta.tags.integration, "agent_integrated");
  assert.equal(after[0].meta.log_targets[0].value, "C:\\ProgramData\\jobber\\logs\\*.log");
});

test("applyServiceOverlay merges environment and log targets", () => {
  const merged = applyServiceOverlay(
    {
      tags: { role: "worker" },
      log_targets: [{ kind: "file_glob", value: "C:/app/a.log" }],
      _pm2_log_targets: [{ kind: "file_glob", value: "C:/pm2/out.log" }],
    },
    {
      environment: "prod",
      product: "rb",
      log_targets: [{ kind: "file_glob", value: "C:/custom/*.log" }],
      links: [{ label: "UI", url: "https://example.com" }],
    },
  );
  assert.equal(merged.tags.environment, "prod");
  assert.equal(merged.group.product, "rb");
  assert.equal(merged.links.length, 1);
  assert.equal(mergeLogTargets(merged.log_targets).length, 3);
});

test("configFileName is stable for instance key", () => {
  const a = configFileName("my-app", "C:\\apps\\my-app");
  const b = configFileName("my-app", "c:\\apps\\my-app");
  assert.equal(a, b);
  assert.match(a, /^my-app__/);
});

test("normalizeOverlay requires identity fields", () => {
  assert.equal(normalizeOverlay({ environment: "prod" }), null);
  const ok = normalizeOverlay({
    service_type: "x",
    instance_key: "C:\\x",
    environment: "staging",
    log_targets: ["C:/logs/*"],
  });
  assert.equal(ok.environment, "staging");
  assert.equal(ok.log_targets[0].value, "C:/logs/*");
});
