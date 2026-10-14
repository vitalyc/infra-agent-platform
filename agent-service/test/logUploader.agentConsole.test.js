const test = require("node:test");
const assert = require("node:assert/strict");
const {
  agentConsoleTargets,
  defaultAgentConsoleGlobs,
  AGENT_CONSOLE_SERVICE_TYPE,
  AGENT_CONSOLE_INSTANCE_KEY,
  LogUploader,
} = require("../src/logUploader");
const { InMemoryInventoryStore } = require("../src/store");

test("defaultAgentConsoleGlobs are platform-specific", () => {
  const win = defaultAgentConsoleGlobs("win32");
  assert.ok(win.includes("C:/infra-agent/shared/logs/out.log"));
  assert.ok(win.includes("C:/pm2/home/logs/infra-agent-service-out.log"));
  const linux = defaultAgentConsoleGlobs("linux");
  assert.ok(linux.includes("/opt/infra-agent/shared/logs/out.log"));
  assert.ok(linux.includes("/root/.pm2/logs/infra-agent-service-out.log"));
});

test("agentConsoleTargets uses defaults when override empty", () => {
  const targets = agentConsoleTargets("", "win32");
  assert.ok(targets.length >= 2);
  assert.equal(targets[0].kind, "file_glob");
  assert.equal(targets[0].value, "C:/infra-agent/shared/logs/out.log");
});

test("agentConsoleTargets respects comma-separated override", () => {
  const targets = agentConsoleTargets("D:/a/out.log, D:/a/err.log", "linux");
  assert.deepEqual(
    targets.map((t) => t.value),
    ["D:/a/out.log", "D:/a/err.log"],
  );
});

test("reserved console identity constants", () => {
  assert.equal(AGENT_CONSOLE_SERVICE_TYPE, "infra-agent-service");
  assert.equal(AGENT_CONSOLE_INSTANCE_KEY, "_console_");
});

test("LogUploader tick with empty inventory still uploads agent console", async () => {
  const store = new InMemoryInventoryStore({});
  const uploaded = [];
  const uploader = new LogUploader({
    store,
    agentId: "i-test",
    mode: "control_plane",
    intervalMs: 1000,
    maxUploadBytes: 1024,
    verbose: false,
    agentConsoleLogGlobs: "",
    uploadViaControlPlane: async (opts) => {
      uploaded.push({
        serviceType: opts.serviceType,
        instanceKey: opts.instanceKey,
        key: opts.key,
      });
    },
  });

  // Force targets that won't match real files — tick should still attempt console identity
  // without early-returning on empty inventory.
  uploader.agentConsoleLogGlobs = "C:/definitely-missing-agent-console-*.log";
  await uploader.tick();

  assert.ok(uploader.lastRun);
  assert.equal(uploader.lastRun.uploaded, 0);
  // No throw / early empty-inventory return that skipped console path.
  assert.ok(typeof uploader.lastRun.ms === "number");
  assert.equal(uploaded.length, 0);
});

test("LogUploader uploads agent console under reserved identity when files exist", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-console-"));
  const outPath = path.join(dir, "out.log");
  const errPath = path.join(dir, "err.log");
  fs.writeFileSync(outPath, "hello out\n");
  fs.writeFileSync(errPath, "hello err\n");

  const store = new InMemoryInventoryStore({});
  const uploaded = [];
  const uploader = new LogUploader({
    store,
    agentId: "i-test",
    mode: "control_plane",
    intervalMs: 1000,
    maxUploadBytes: 1024,
    verbose: false,
    agentConsoleLogGlobs: `${outPath.replace(/\\/g, "/")},${errPath.replace(/\\/g, "/")}`,
    uploadViaControlPlane: async (opts) => {
      uploaded.push({
        serviceType: opts.serviceType,
        instanceKey: opts.instanceKey,
        basename: require("node:path").basename(opts.absPath),
      });
    },
  });

  await uploader.tick();
  assert.equal(uploader.lastRun.uploaded, 2);
  assert.equal(uploaded.length, 2);
  assert.ok(uploaded.every((u) => u.serviceType === "infra-agent-service"));
  assert.ok(uploaded.every((u) => u.instanceKey === "_console_"));
  const names = uploaded.map((u) => u.basename).sort();
  assert.deepEqual(names, ["err.log", "out.log"]);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("resetSkipCache re-uploads unchanged files on the next tick", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-reinit-"));
  const outPath = path.join(dir, "out.log");
  fs.writeFileSync(outPath, "hello out\n");

  const store = new InMemoryInventoryStore({});
  const uploaded = [];
  const uploader = new LogUploader({
    store,
    agentId: "i-test",
    mode: "control_plane",
    intervalMs: 1000,
    maxUploadBytes: 1024,
    verbose: false,
    agentConsoleLogGlobs: outPath.replace(/\\/g, "/"),
    uploadViaControlPlane: async () => {
      uploaded.push(Date.now());
    },
  });

  await uploader.tick();
  assert.equal(uploaded.length, 1);
  await uploader.tick();
  assert.equal(uploaded.length, 1);
  assert.equal(uploader.lastRun.skipped, 1);

  uploader.resetSkipCache();
  await uploader.tick();
  assert.equal(uploaded.length, 2);
  assert.equal(uploader.lastRun.uploaded, 1);

  fs.rmSync(dir, { recursive: true, force: true });
});
