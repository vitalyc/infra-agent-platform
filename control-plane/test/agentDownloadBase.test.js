const assert = require("node:assert/strict");
const { applyAgentDownloadBase } = require("../src/agentDownloadBase");

const base = "https://www.virtualott.com/infra";
const portal =
  "https://infra.virtualott.com/api/v1/agents/TOR-ARENA-SIGNAGE/command-bundles/agent-service.zip";

assert.equal(
  applyAgentDownloadBase(portal, base),
  "https://www.virtualott.com/infra/api/v1/agents/TOR-ARENA-SIGNAGE/command-bundles/agent-service.zip",
);

assert.equal(
  applyAgentDownloadBase(portal, base + "/"),
  "https://www.virtualott.com/infra/api/v1/agents/TOR-ARENA-SIGNAGE/command-bundles/agent-service.zip",
);

assert.equal(applyAgentDownloadBase(portal, ""), portal);
assert.equal(
  applyAgentDownloadBase("https://bucket.s3.amazonaws.com/commands/agent-service.zip", base),
  "https://bucket.s3.amazonaws.com/commands/agent-service.zip",
);

const already =
  "https://www.virtualott.com/infra/api/v1/agents/NBA-HQ-15/command-bundles/agent-service.zip";
assert.equal(applyAgentDownloadBase(already, base), already);

console.log("agentDownloadBase.test.js ok");
