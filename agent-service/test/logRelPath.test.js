const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { buildLogObjectKey, sanitizeRelPath } = require("../src/logs-s3");
const { globRootDir, relPathUnderGlob, expandLogTargetsWithRel, LogUploader } = require("../src/logUploader");
const { InMemoryInventoryStore } = require("../src/store");

test("sanitizeRelPath keeps nested job folders", () => {
  assert.equal(sanitizeRelPath("General-2026-09-08.log"), "General-2026-09-08.log");
  assert.equal(
    sanitizeRelPath("a3a6766e-7d97-4040-b963-7fdb4e11c95d/General-2026-09-08.log"),
    "a3a6766e-7d97-4040-b963-7fdb4e11c95d/General-2026-09-08.log",
  );
});

test("buildLogObjectKey nests relative path after instance hash", () => {
  const key = buildLogObjectKey({
    prefix: "infra-agent-logs",
    agentId: "i-test",
    serviceType: "augmentor-jobber",
    instanceKey: "C:\\ProgramData\\jobber",
    fileRelPath: "uuid-1/General-2026-09-08.log",
  });
  assert.match(key, /\/uuid-1\/General-2026-09-08\.log$/);
  assert.equal(key.split("/").includes("uuid-1"), true);
});

test("relPathUnderGlob preserves uuid folders under log/**", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jobber-log-"));
  const uuid = "a3a6766e-7d97-4040-b963-7fdb4e11c95d";
  const file = path.join(root, uuid, "General-2026-09-08.log");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "x\n");
  const glob = path.join(root, "**", "*.log");
  const rel = relPathUnderGlob(file, glob);
  assert.equal(rel.replace(/\\/g, "/"), `${uuid}/General-2026-09-08.log`);
  fs.rmSync(root, { recursive: true, force: true });
});

test("expandLogTargetsWithRel does not collapse same basename in different folders", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jobber-log-"));
  const a = path.join(root, "job-a", "General-2026-09-08.log");
  const b = path.join(root, "job-b", "General-2026-09-08.log");
  fs.mkdirSync(path.dirname(a), { recursive: true });
  fs.mkdirSync(path.dirname(b), { recursive: true });
  fs.writeFileSync(a, "a\n");
  fs.writeFileSync(b, "b\n");
  const entries = await expandLogTargetsWithRel([
    { kind: "file_glob", value: path.join(root, "**", "*.log").replace(/\\/g, "/") },
  ]);
  assert.equal(entries.length, 2);
  const rels = entries.map((e) => e.relPath.replace(/\\/g, "/")).sort();
  assert.deepEqual(rels, ["job-a/General-2026-09-08.log", "job-b/General-2026-09-08.log"]);
  fs.rmSync(root, { recursive: true, force: true });
});

test("LogUploader uploads two same-named files under different rel paths", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "jobber-log-"));
  const a = path.join(root, "job-a", "General-2026-09-08.log");
  const b = path.join(root, "job-b", "General-2026-09-08.log");
  fs.mkdirSync(path.dirname(a), { recursive: true });
  fs.mkdirSync(path.dirname(b), { recursive: true });
  fs.writeFileSync(a, "a\n");
  fs.writeFileSync(b, "b\n");

  const store = new InMemoryInventoryStore({});
  store.register({
    service_type: "augmentor-jobber",
    instance_key: root,
    log_targets: [{ kind: "file_glob", value: path.join(root, "**", "*.log").replace(/\\/g, "/") }],
  });

  const uploaded = [];
  const uploader = new LogUploader({
    store,
    agentId: "i-test",
    mode: "control_plane",
    intervalMs: 1000,
    maxUploadBytes: 1024,
    verbose: false,
    agentConsoleLogGlobs: "C:/definitely-missing-agent-console-*.log",
    uploadViaControlPlane: async (opts) => {
      uploaded.push(opts.key);
    },
  });

  await uploader.tick();
  const jobKeys = uploaded.filter((k) => k.includes("job-a") || k.includes("job-b"));
  assert.equal(jobKeys.length, 2);
  assert.ok(jobKeys.some((k) => k.includes("job-a/General-2026-09-08.log")));
  assert.ok(jobKeys.some((k) => k.includes("job-b/General-2026-09-08.log")));
  fs.rmSync(root, { recursive: true, force: true });
});

test("globRootDir strips wildcard suffix", () => {
  const dir = globRootDir("C:/ProgramData/jobber/log/**/*.log");
  assert.match(dir.replace(/\\/g, "/"), /\/log$/);
});
