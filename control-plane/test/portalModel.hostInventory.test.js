const assert = require("node:assert/strict");
const path = require("path");
const portalModel = require(path.join(__dirname, "..", "src", "portalModel"));

const nowIso = new Date().toISOString();
const baseOpts = { deadTimeoutMs: 90_000, nowMs: Date.now() };

function liveHost(overrides = {}) {
  return {
    agent_id: "i-test",
    last_seen_at: nowIso,
    tags: {},
    host_facts: {},
    service_instances: [],
    ...overrides,
  };
}

{
  const rec = liveHost({
    host_facts: {
      network: {
        ec2: {
          tags_available: true,
          tags: { product: "dtc", environment: "staging" },
        },
      },
    },
  });
  assert.deepEqual(portalModel.hostProducts(rec, baseOpts), ["dtc"]);
  assert.deepEqual(portalModel.hostEnvironments(rec, baseOpts), ["staging"]);
}

{
  const rec = liveHost({
    host_facts: {
      network: {
        ec2: {
          tags_available: true,
          tags: { product: "dtc", environment: "staging" },
        },
      },
    },
    service_instances: [
      {
        service_type: "rb",
        instance_key: "C:\\rb",
        status: "live",
        last_seen_at: nowIso,
        tags: { product: "render_box", environment: "prod" },
      },
    ],
  });
  assert.deepEqual(portalModel.hostProducts(rec, baseOpts), ["render_box", "dtc"]);
  assert.deepEqual(portalModel.hostEnvironments(rec, baseOpts), ["prod", "staging"]);
}

{
  const rec = liveHost({
    service_instances: [
      {
        service_type: "jobber",
        instance_key: "a",
        status: "live",
        last_seen_at: nowIso,
        tags: { product: "augmentor", environment: "nba" },
      },
      {
        service_type: "rb",
        instance_key: "b",
        status: "live",
        last_seen_at: nowIso,
        tags: { product: "render_box", environment: "prod" },
      },
    ],
  });
  assert.deepEqual(portalModel.hostProducts(rec, baseOpts), ["augmentor", "render_box"]);
  assert.deepEqual(portalModel.hostEnvironments(rec, baseOpts), ["nba", "prod"]);
}

{
  const rec = liveHost({
    host_facts: {
      network: {
        ec2: {
          tags_available: true,
          tags: { product: "dtc" },
        },
      },
    },
    service_instances: [
      {
        service_type: "old",
        instance_key: "dead-one",
        status: "dead",
        last_seen_at: nowIso,
        missing_since_at: nowIso,
        tags: { product: "ghost", environment: "gone" },
      },
      {
        service_type: "live",
        instance_key: "live-one",
        status: "live",
        last_seen_at: nowIso,
        group: { product: "render_box" },
        tags: { environment: "nba" },
      },
    ],
  });
  assert.deepEqual(portalModel.hostProducts(rec, baseOpts), ["render_box", "dtc"]);
  assert.deepEqual(portalModel.hostEnvironments(rec, baseOpts), ["nba"]);
  assert.ok(!portalModel.hostProducts(rec, baseOpts).includes("ghost"));
}

{
  const rec = liveHost();
  assert.deepEqual(portalModel.hostProducts(rec, baseOpts), ["unassigned"]);
  assert.deepEqual(portalModel.hostEnvironments(rec, baseOpts), ["unassigned"]);
}

{
  const rec = liveHost({
    host_facts: {
      config_tags: { AGENT_TAG_PRODUCT: "augmentor", AGENT_TAG_ENVIRONMENT: "espn" },
    },
    service_instances: [
      {
        service_type: "jobber",
        instance_key: "x",
        status: "live",
        last_seen_at: nowIso,
        tags: { product: "augmentor", environment: "nba" },
      },
    ],
  });
  // Dedupe: service first, host tag not repeated
  assert.deepEqual(portalModel.hostProducts(rec, baseOpts), ["augmentor"]);
  assert.deepEqual(portalModel.hostEnvironments(rec, baseOpts), ["nba", "espn"]);
}

{
  const item = portalModel.buildHostListItem(
    liveHost({
      host_facts: {
        network: { ec2: { tags_available: true, tags: { app: "dtc" } } },
      },
      service_instances: [
        {
          service_type: "s",
          instance_key: "k",
          status: "live",
          last_seen_at: nowIso,
          tags: { product: "render_box", environment: "prod" },
        },
      ],
    }),
    baseOpts,
  );
  assert.deepEqual(item.products, ["render_box", "dtc"]);
  assert.deepEqual(item.environments, ["prod"]);
}

{
  const item = portalModel.buildHostListItem(
    liveHost({
      agent_id: "custom-agent",
      host_facts: {
        hostname: "jobber-ASG",
        network: {
          ec2: {
            instance_id: "i-0518346919a974e63",
            tags_available: true,
            tags: {},
          },
        },
      },
    }),
    baseOpts,
  );
  assert.equal(item.ec2_instance_id, "i-0518346919a974e63");
}

{
  const item = portalModel.buildHostListItem(
    liveHost({
      agent_id: "DESKTOP-1",
      host_facts: {
        hostname: "DESKTOP-1",
        network: {
          macs: ["aa:bb:cc:dd:ee:ff"],
          interfaces: [{ interface: "Ethernet", address: "192.168.1.9", mac: "AA-BB-CC-DD-EE-FF" }],
        },
      },
    }),
    baseOpts,
  );
  assert.equal(item.ec2_instance_id, null);
  assert.deepEqual(item.macs, ["aa:bb:cc:dd:ee:ff"]);
  assert.equal(item.internal_ip, "192.168.1.9");
  assert.equal(item.public_ip, null);
}

{
  const item = portalModel.buildHostListItem(
    liveHost({
      agent_id: "i-abc",
      observed_client_ip: "203.0.113.44",
      host_facts: {
        network: {
          primary_ip: "10.0.1.8",
          interfaces: [{ interface: "ens5", address: "10.0.1.8" }],
          ec2: { instance_id: "i-abc", private_ipv4: "10.0.1.8", public_ipv4: "198.51.100.9" },
        },
      },
    }),
    baseOpts,
  );
  assert.equal(item.internal_ip, "10.0.1.8");
  assert.equal(item.public_ip, "198.51.100.9");
}

{
  const item = portalModel.buildHostListItem(
    liveHost({
      agent_id: "ARENA-1",
      observed_client_ip: "203.0.113.77",
      host_facts: {
        network: {
          primary_ip: "192.168.10.4",
          interfaces: [{ interface: "Ethernet", address: "192.168.10.4" }],
          ec2: null,
        },
      },
    }),
    baseOpts,
  );
  assert.equal(item.internal_ip, "192.168.10.4");
  assert.equal(item.public_ip, "203.0.113.77");
}

{
  const item = portalModel.buildHostListItem(liveHost({ agent_id: "NO-NET" }), baseOpts);
  assert.deepEqual(item.macs, []);
}

console.log("portalModel.hostProducts/environments union: ok");
