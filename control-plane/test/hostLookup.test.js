const test = require("node:test");
const assert = require("node:assert/strict");
const { lookupHosts, parseLookupQuery } = require("../src/hostLookup");

const nowIso = new Date().toISOString();

function rec(overrides = {}) {
  return {
    agent_id: "host-a",
    last_seen_at: nowIso,
    tags: {},
    host_facts: {},
    service_instances: [],
    ...overrides,
  };
}

const opts = { deadTimeoutMs: 90_000, nowMs: Date.now() };

test("parseLookupQuery requires at least one identity", () => {
  assert.equal(parseLookupQuery({}).ok, false);
  assert.equal(parseLookupQuery({}).error, "lookup_query_required");
  assert.equal(parseLookupQuery({ mac: "00:00:00:00:00:00" }).error, "invalid_mac");
  assert.equal(parseLookupQuery({ ip: "not-an-ip" }).error, "invalid_ip");
  assert.equal(parseLookupQuery({ host_type: "other", hostname: "x" }).error, "unknown_host_type");
  assert.equal(parseLookupQuery({ hostname: "pc1" }).ok, true);
  assert.equal(parseLookupQuery({ ip: "10.1.2.3" }).ok, true);
});

test("empty fleet returns empty matches", () => {
  const r = lookupHosts([], { hostname: "nowhere" }, opts);
  assert.equal(r.ok, true);
  assert.deepEqual(r.matches, []);
});

test("on-prem host matches MAC and hostname, not EC2", () => {
  const onPrem = rec({
    agent_id: "ARENA-PC-01",
    host_facts: {
      hostname: "ARENA-PC-01",
      display_hostname: "ARENA-PC-01",
      os_family: "windows",
      injecto: { present: true, injecto_version: "1.2.3" },
      network: {
        macs: ["aa:bb:cc:dd:ee:ff"],
        interfaces: [{ interface: "Ethernet", address: "10.1.2.3", mac: "aa:bb:cc:dd:ee:ff" }],
        ec2: null,
      },
    },
  });
  const byMac = lookupHosts([onPrem], { mac: "AA-BB-CC-DD-EE-FF", host_type: "injecto" }, opts);
  assert.equal(byMac.matches.length, 1);
  assert.equal(byMac.matches[0].agent_id, "ARENA-PC-01");
  assert.equal(byMac.matches[0].match_score, 80);
  assert.deepEqual(byMac.matches[0].matched_on, ["mac"]);
  assert.deepEqual(byMac.matches[0].macs, ["aa:bb:cc:dd:ee:ff"]);
  assert.equal(byMac.matches[0].internal_ip, "10.1.2.3");

  const byIp = lookupHosts([onPrem], { ip: "10.1.2.3", host_type: "injecto" }, opts);
  assert.equal(byIp.matches.length, 1);
  assert.equal(byIp.matches[0].agent_id, "ARENA-PC-01");
  assert.equal(byIp.matches[0].match_score, 70);
  assert.deepEqual(byIp.matches[0].matched_on, ["ip"]);

  const byEc2 = lookupHosts([onPrem], { ec2_instance_id: "i-abc" }, opts);
  assert.deepEqual(byEc2.matches, []);
});

test("EC2 id ranks above hostname; colliding hostnames omit uniqueness bonus", () => {
  const a = rec({
    agent_id: "arena-a",
    host_facts: {
      hostname: "INJECTO-1",
      display_hostname: "INJECTO-1",
      injecto: { present: true },
      network: { ec2: { instance_id: "i-aaa111", tags: { Name: "INJECTO-1" } } },
    },
  });
  const b = rec({
    agent_id: "arena-b",
    host_facts: {
      hostname: "INJECTO-1",
      display_hostname: "INJECTO-1",
      injecto: { present: true },
      network: { ec2: { instance_id: "i-bbb222", tags: { Name: "INJECTO-1" } } },
    },
  });

  const byName = lookupHosts([a, b], { hostname: "injecto-1" }, opts);
  assert.equal(byName.matches.length, 2);
  assert.equal(byName.matches[0].match_score, 40);
  assert.equal(byName.matches[1].match_score, 40);
  assert.deepEqual(
    byName.matches.map((m) => m.agent_id).sort(),
    ["arena-a", "arena-b"],
  );

  const byEc2 = lookupHosts([a, b], { hostname: "INJECTO-1", ec2_instance_id: "i-aaa111" }, opts);
  assert.equal(byEc2.matches[0].agent_id, "arena-a");
  assert.equal(byEc2.matches[0].match_score, 140);
  assert.deepEqual(byEc2.matches[0].matched_on, ["ec2_instance_id", "hostname"]);
  assert.equal(byEc2.matches[1].agent_id, "arena-b");
  assert.equal(byEc2.matches[1].match_score, 40);
});

test("unique hostname adds +10", () => {
  const unique = rec({
    agent_id: "only",
    host_facts: {
      hostname: "UNIQUE-PC",
      display_hostname: "UNIQUE-PC",
      network: {},
    },
  });
  const other = rec({
    agent_id: "other",
    host_facts: { hostname: "OTHER", display_hostname: "OTHER", network: {} },
  });
  const r = lookupHosts([unique, other], { hostname: "UNIQUE-PC" }, opts);
  assert.equal(r.matches.length, 1);
  assert.equal(r.matches[0].match_score, 50);
  assert.deepEqual(r.matches[0].matched_on, ["hostname"]);
});

test("host_type=injecto excludes general hosts", () => {
  const injecto = rec({
    agent_id: "inj",
    host_facts: {
      hostname: "same",
      injecto: { present: true },
      network: {},
    },
  });
  const general = rec({
    agent_id: "gen",
    host_facts: { hostname: "same", network: {} },
  });
  const r = lookupHosts([injecto, general], { hostname: "same", host_type: "injecto" }, opts);
  assert.equal(r.matches.length, 1);
  assert.equal(r.matches[0].agent_id, "inj");
  assert.equal(r.matches[0].host_type, "injecto");
});

test("EC2 Name tag and local_hostname are hostname aliases", () => {
  const recEc2 = rec({
    agent_id: "i-xyz",
    host_facts: {
      hostname: "ip-10-0-1-42.ec2.internal",
      display_hostname: "reports-dev-01",
      network: {
        ec2: {
          instance_id: "i-xyz",
          local_hostname: "ip-10-0-1-42",
          tags: { Name: "reports-dev-01" },
        },
      },
    },
  });
  const byTag = lookupHosts([recEc2], { hostname: "reports-dev-01" }, opts);
  assert.equal(byTag.matches.length, 1);
  const byLocal = lookupHosts([recEc2], { hostname: "ip-10-0-1-42" }, opts);
  assert.equal(byLocal.matches.length, 1);
});

test("portal Host column (agent_id Zeev1) and Windows computer name both match", () => {
  const zeev = rec({
    agent_id: "Zeev1",
    host_facts: {
      hostname: "DESKTOP-FC6L8U4",
      display_hostname: "DESKTOP-FC6L8U4",
      os_family: "windows",
      commands_platform: "win",
      injecto: { present: true, injecto_version: "Cudasnyk_3.0.7" },
      network: { ec2: null, macs: [] },
    },
  });
  const byPortalName = lookupHosts([zeev], { hostname: "Zeev1", host_type: "injecto" }, opts);
  assert.equal(byPortalName.matches.length, 1);
  assert.equal(byPortalName.matches[0].agent_id, "Zeev1");
  assert.deepEqual(byPortalName.matches[0].matched_on, ["hostname"]);

  const byMachine = lookupHosts([zeev], { hostname: "DESKTOP-FC6L8U4", host_type: "injecto" }, opts);
  assert.equal(byMachine.matches.length, 1);
  assert.equal(byMachine.matches[0].agent_id, "Zeev1");
});

test("lookup matches public IP from observed heartbeat address", () => {
  const arena = rec({
    agent_id: "ARENA-PC-02",
    observed_client_ip: "203.0.113.55",
    host_facts: {
      hostname: "ARENA-PC-02",
      injecto: { present: true },
      network: {
        primary_ip: "192.168.4.12",
        interfaces: [{ interface: "Ethernet", address: "192.168.4.12" }],
        ec2: null,
      },
    },
  });
  const byPublic = lookupHosts([arena], { ip: "203.0.113.55", host_type: "injecto" }, opts);
  assert.equal(byPublic.matches.length, 1);
  assert.equal(byPublic.matches[0].public_ip, "203.0.113.55");
  assert.equal(byPublic.matches[0].internal_ip, "192.168.4.12");
  assert.deepEqual(byPublic.matches[0].matched_on, ["ip"]);
});
