const test = require("node:test");
const assert = require("node:assert/strict");
const portalModel = require("../../control-plane/src/portalModel");
const { collectInjectoHostFacts } = require("../src/injectoCollector");

test("collectInjectoHostFacts returns null on non-windows", async () => {
  if (process.platform === "win32") {
    const facts = await collectInjectoHostFacts();
    assert.ok(facts && typeof facts === "object");
    assert.ok("present" in facts);
    assert.ok(Array.isArray(facts.nvidia_gpus));
    assert.ok(Array.isArray(facts.errors));
  } else {
    assert.equal(await collectInjectoHostFacts(), null);
  }
});

test("buildHostListItem projects injecto summary", () => {
  const rec = {
    agent_id: "host-1",
    last_seen_at: new Date().toISOString(),
    host_facts: {
      os_family: "windows",
      hostname: "INJECTO-1",
      display_hostname: "INJECTO-1",
      agent_version: "0.1.0",
      injecto: {
        present: true,
        injecto_version: "Cudasnyk_1.2.3",
        medialook_version: "2.7.0",
        medialook_plugin: "1.7.0.51",
        bluefish_mode: "FIFO",
        bluefish_version: "6.6.0.49",
        nvidia_gpus: ["NVIDIA GeForce RTX 4090 32.0.15.1"],
        collected_at: "2026-07-20T12:00:00.000Z",
        errors: [],
      },
    },
    host_status: {},
    service_instances: [],
    tags: {},
  };
  const item = portalModel.buildHostListItem(rec, { deadTimeoutMs: 90_000 });
  assert.equal(item.injecto.injecto_version, "Cudasnyk_1.2.3");
  assert.equal(item.injecto.nvidia_gpu_count, 1);
  assert.equal(item.gpu.count, 1);
  const detail = portalModel.buildHostDetail(rec, { deadTimeoutMs: 90_000 });
  assert.equal(detail.host_facts.injecto.bluefish_mode, "FIFO");
});
