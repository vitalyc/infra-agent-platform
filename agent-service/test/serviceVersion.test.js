const test = require("node:test");
const assert = require("node:assert/strict");
const { InMemoryInventoryStore } = require("../src/store");
const { isUsableServiceVersion, pickServiceVersion } = require("../src/serviceVersion");

test("isUsableServiceVersion rejects placeholders", () => {
  assert.equal(isUsableServiceVersion("1.1.0"), true);
  assert.equal(isUsableServiceVersion("0.0.0"), false);
  assert.equal(isUsableServiceVersion("unknown"), false);
  assert.equal(isUsableServiceVersion(""), false);
  assert.equal(isUsableServiceVersion(null), false);
});

test("pickServiceVersion prefers a real version over 0.0.0", () => {
  assert.equal(pickServiceVersion("0.0.0", "1.1.0"), "1.1.0");
  assert.equal(pickServiceVersion("1.2.0", "1.1.0"), "1.2.0");
  assert.equal(pickServiceVersion("0.0.0", null), "0.0.0");
});

test("app register 0.0.0 does not clobber PM2 package.json version", () => {
  const store = new InMemoryInventoryStore({});
  store.register({
    service_type: "augmentor-jobber",
    instance_key: "C:\\jobber\\current",
    pid: 5652,
    version: "1.1.0",
    tags: { discovery_mode: "pm2" },
    discovery: { source: "pm2", method: "pm2_jlist", by: "agent-service" },
  });
  store.register({
    service_type: "augmentor-jobber",
    instance_key: "C:\\jobber\\current",
    pid: 5652,
    version: "0.0.0",
    tags: { discovery_mode: "app_register", product: "augmentor", role: "jobber" },
    discovery: { source: "app_register", method: "app_register", by: "app" },
  });
  const row = store.getInventorySnapshot()[0];
  assert.equal(row.version, "1.1.0");
});

test("app heartbeat 0.0.0 does not clobber an existing version", () => {
  const store = new InMemoryInventoryStore({});
  store.register({
    service_type: "augmentor-jobber",
    instance_key: "C:\\jobber\\current",
    pid: 5652,
    version: "1.1.0",
  });
  store.heartbeat({
    service_type: "augmentor-jobber",
    instance_key: "C:\\jobber\\current",
    pid: 5652,
    version: "0.0.0",
  });
  const row = store.getInventorySnapshot()[0];
  assert.equal(row.version, "1.1.0");
});

test("usable app version still updates", () => {
  const store = new InMemoryInventoryStore({});
  store.register({
    service_type: "augmentor-jobber",
    instance_key: "C:\\jobber\\current",
    pid: 5652,
    version: "1.1.0",
  });
  store.heartbeat({
    service_type: "augmentor-jobber",
    instance_key: "C:\\jobber\\current",
    pid: 5652,
    version: "1.2.0",
  });
  const row = store.getInventorySnapshot()[0];
  assert.equal(row.version, "1.2.0");
});
