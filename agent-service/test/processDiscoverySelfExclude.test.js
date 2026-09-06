const test = require("node:test");
const assert = require("node:assert/strict");
const { isAgentSelfProcess, normalizeProcessRow } = require("../src/processDiscovery");

test("isAgentSelfProcess matches agent pid", () => {
  assert.equal(isAgentSelfProcess({ pid: 8468, commandLine: "" }, 8468), true);
  assert.equal(isAgentSelfProcess({ pid: 8868, commandLine: "" }, 8468), false);
});

test("isAgentSelfProcess matches infra-agent-service command line", () => {
  assert.equal(
    isAgentSelfProcess({
      pid: 1,
      commandLine: 'node C:\\infra-agent\\releases\\2.0.0\\src\\server.js',
    }),
    true,
  );
  assert.equal(
    isAgentSelfProcess({
      pid: 1,
      commandLine: "node C:\\ProgramData\\jobber\\index.js",
    }),
    false,
  );
  assert.equal(
    isAgentSelfProcess({
      pid: 1,
      commandLine: "PM2 ... infra-agent-service",
    }),
    true,
  );
});

test("normalizeProcessRow keeps CommandLine", () => {
  const row = normalizeProcessRow({
    ProcessId: 42,
    Name: "node.exe",
    ExecutablePath: "C:\\Program Files\\nodejs\\node.exe",
    CommandLine: "node server.js",
  });
  assert.equal(row.pid, 42);
  assert.equal(row.commandLine, "node server.js");
});

test("processNameMatches supports Augment*.exe glob", () => {
  const { processNameMatches } = require("../src/processDiscovery");
  assert.equal(processNameMatches("augmentor.exe", "augment*.exe"), true);
  assert.equal(processNameMatches("augment.exe", "augment*.exe"), true);
  assert.equal(processNameMatches("augmentfoo.exe", "augment*.exe"), true);
  assert.equal(processNameMatches("node.exe", "augment*.exe"), false);
  assert.equal(processNameMatches("xaugment.exe", "augment*.exe"), false);
  assert.equal(processNameMatches("augmentor.exe", "augmentor.exe"), true);
});
