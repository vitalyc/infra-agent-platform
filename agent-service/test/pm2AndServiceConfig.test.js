const test = require("node:test");
const assert = require("node:assert/strict");
const { findCorrelatedRecord, resolveInstanceKey } = require("../src/pm2Discovery");
const { applyServiceOverlay, mergeLogTargets } = require("../src/inventoryMerge");
const { configFileName, normalizeOverlay } = require("../src/serviceConfigStore");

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

test("findCorrelatedRecord matches by pid", () => {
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
