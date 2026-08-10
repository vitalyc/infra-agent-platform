const test = require("node:test");
const assert = require("node:assert/strict");
const {
  AGENT_CONSOLE_SERVICE_TYPE,
  AGENT_CONSOLE_INSTANCE_KEY,
  isAgentConsoleLogIdentity,
  resolveLogViewIdentity,
} = require("../src/agentConsoleLogs");

function fakeStore(opts = {}) {
  const agents = new Map();
  if (opts.agentId) {
    agents.set(opts.agentId, {
      agent_id: opts.agentId,
      service_instances: opts.services || [],
    });
  }
  return {
    agents,
    getServiceInstance(agentId, serviceType, instanceKey) {
      const rec = agents.get(agentId);
      if (!rec) return null;
      const want = `${serviceType}::${String(instanceKey).toLowerCase()}`;
      for (const s of rec.service_instances || []) {
        const got = `${s.service_type}::${String(s.instance_key).toLowerCase()}`;
        if (got === want) return s;
      }
      return null;
    },
  };
}

test("isAgentConsoleLogIdentity matches reserved keys", () => {
  assert.equal(isAgentConsoleLogIdentity(AGENT_CONSOLE_SERVICE_TYPE, AGENT_CONSOLE_INSTANCE_KEY), true);
  assert.equal(isAgentConsoleLogIdentity("augmentor-jobber", AGENT_CONSOLE_INSTANCE_KEY), false);
  assert.equal(isAgentConsoleLogIdentity(AGENT_CONSOLE_SERVICE_TYPE, "C:\\x"), false);
});

test("resolveLogViewIdentity allows agent console without inventory row", () => {
  const store = fakeStore({ agentId: "i-abc" });
  const id = resolveLogViewIdentity(store, "i-abc", AGENT_CONSOLE_SERVICE_TYPE, AGENT_CONSOLE_INSTANCE_KEY);
  assert.deepEqual(id, {
    canonType: AGENT_CONSOLE_SERVICE_TYPE,
    canonKey: AGENT_CONSOLE_INSTANCE_KEY,
  });
});

test("resolveLogViewIdentity still 404s unknown agents", () => {
  const store = fakeStore({});
  assert.equal(
    resolveLogViewIdentity(store, "i-missing", AGENT_CONSOLE_SERVICE_TYPE, AGENT_CONSOLE_INSTANCE_KEY),
    null,
  );
});

test("resolveLogViewIdentity prefers real inventory service", () => {
  const store = fakeStore({
    agentId: "i-abc",
    services: [{ service_type: "Jobber", instance_key: "C:\\app" }],
  });
  const id = resolveLogViewIdentity(store, "i-abc", "Jobber", "C:\\app");
  assert.deepEqual(id, { canonType: "Jobber", canonKey: "C:\\app" });
});
