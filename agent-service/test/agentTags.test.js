const assert = require("node:assert/strict");
const { readConfigTags, resolveEnvironmentLabel } = require("../src/agentTags");

{
  const cfg = readConfigTags({
    AGENT_TAG_ENVIRONMENT: " espn ",
    ENVIRONMENT: "ignored-when-agent-tag-set",
    AGENT_TAG_PRODUCT: "augmentor",
  });
  assert.equal(cfg.AGENT_TAG_ENVIRONMENT, "espn");
  assert.equal(cfg.ENVIRONMENT, "ignored-when-agent-tag-set");
  assert.equal(cfg.AGENT_TAG_PRODUCT, "augmentor");
}

{
  assert.equal(
    resolveEnvironmentLabel({
      agentTagEnvironment: "espn",
      ec2Environment: "prod",
      nodeEnvironment: "development",
    }),
    "espn",
  );
  assert.equal(
    resolveEnvironmentLabel({
      agentTagEnvironment: null,
      ec2Environment: "prod",
      nodeEnvironment: "development",
    }),
    "prod",
  );
  assert.equal(
    resolveEnvironmentLabel({
      agentTagEnvironment: "",
      ec2Environment: null,
      nodeEnvironment: "development",
    }),
    "development",
  );
}

console.log("agentTags tests passed");
