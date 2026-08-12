const assert = require("node:assert/strict");
const path = require("node:path");
const portalModel = require(path.join(__dirname, "..", "src", "portalModel"));

{
  const rec = {
    agent_id: "i-test",
    tags: {},
    host_facts: {
      config_tags: {
        AGENT_TAG_ENVIRONMENT: "espn",
        ENVIRONMENT: "development",
        AGENT_TAG_PRODUCT: "augmentor",
      },
      network: {
        ec2: {
          tags_available: true,
          tags: { environment: "prod", Name: "espn-augmentor-server", app: "espn" },
        },
      },
    },
    service_instances: [],
  };

  const hostTags = portalModel.effectiveHostTags(rec);
  assert.equal(hostTags.environment, "espn");
  assert.equal(hostTags.product, "augmentor");
  assert.equal(hostTags.app, "espn");
  assert.equal(hostTags.Name, "espn-augmentor-server");
}

{
  const rec = {
    agent_id: "i-test",
    tags: {},
    host_facts: {
      config_tags: {
        ENVIRONMENT: "development",
      },
      network: {
        ec2: {
          tags_available: true,
          tags: { environment: "prod" },
        },
      },
    },
  };
  const hostTags = portalModel.effectiveHostTags(rec);
  // EC2 wins over ENVIRONMENT when AGENT_TAG is unset
  assert.equal(hostTags.environment, "prod");
}

{
  const rec = {
    agent_id: "i-test",
    tags: {},
    host_facts: {
      config_tags: {
        AGENT_TAG_ENVIRONMENT: "espn",
        ENVIRONMENT: "development",
      },
      network: {
        ec2: {
          tags_available: true,
          tags: { environment: "prod" },
        },
      },
    },
  };
  const env = portalModel.resolveEnvironmentLabel({
    agentTagEnvironment: "espn",
    serviceEnvironment: "development",
    ec2Environment: "prod",
    nodeEnvironment: "development",
  });
  assert.equal(env, "espn");

  const service = portalModel.buildServiceListItem(
    rec,
    { service_type: "dash", instance_key: "x", tags: { environment: "development" } },
    {},
  );
  assert.equal(service.environment, "espn");
}

{
  const injectoRec = {
    agent_id: "win-injecto",
    tags: {},
    host_facts: {
      injecto: { present: true, injecto_version: "1.2.3", nvidia_gpus: [] },
    },
    service_instances: [],
    last_seen_at: new Date().toISOString(),
  };
  const injectoHost = portalModel.buildHostListItem(injectoRec, {});
  assert.equal(injectoHost.host_type, "injecto");
  assert.equal(portalModel.deriveHostType(injectoHost.injecto), "injecto");

  const generalRec = {
    agent_id: "linux-app",
    tags: {},
    host_facts: {},
    service_instances: [],
    last_seen_at: new Date().toISOString(),
  };
  const generalHost = portalModel.buildHostListItem(generalRec, {});
  assert.equal(generalHost.host_type, "general");
  assert.equal(portalModel.deriveHostType(null), "general");
}

console.log("portalModel agent-tag priority tests passed");
