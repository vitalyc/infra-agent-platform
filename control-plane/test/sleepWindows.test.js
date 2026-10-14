const assert = require("node:assert/strict");
const path = require("node:path");
const sleepWindows = require(path.join(__dirname, "..", "src", "sleepWindows"));
const portalModel = require(path.join(__dirname, "..", "src", "portalModel"));

const nowMs = Date.parse("2026-10-14T12:00:00.000Z");

function window(overrides) {
  return {
    window_id: "sleep-1",
    batch_id: "sleep-batch-1",
    agent_id: "host-a",
    starts_at: "2026-10-14T11:00:00.000Z",
    until: "2026-10-14T16:00:00.000Z",
    timezone: "UTC",
    status: "sleeping",
    deferred_reason: null,
    last_sleep_check_at: "2026-10-14T11:55:00.000Z",
    entered_at: "2026-10-14T11:00:00.000Z",
    created_at: "2026-10-14T10:00:00.000Z",
    updated_at: "2026-10-14T11:55:00.000Z",
    ...overrides,
  };
}

{
  const created = sleepWindows.validateCreate({
    startsAt: "2026-10-14T11:00:00.000Z",
    until: "2026-10-14T18:00:00.000Z",
    nowMs,
  });
  assert.equal(created.ok, true);
  assert.equal(created.startMs, nowMs, "a start in the past clamps to now");
}

{
  const bad = sleepWindows.validateCreate({
    startsAt: "2026-10-14T12:00:00.000Z",
    until: "2026-10-14T11:00:00.000Z",
    nowMs,
  });
  assert.equal(bad.ok, false);
}

{
  const active = window();
  assert.equal(sleepWindows.blocksJobs(active, nowMs), true);
  assert.equal(sleepWindows.connectivityOverride(active, nowMs), "sleeping");
  const future = window({ status: "scheduled", starts_at: "2026-10-14T13:00:00.000Z" });
  assert.equal(sleepWindows.blocksJobs(future, nowMs), false);
  assert.equal(sleepWindows.connectivityOverride(future, nowMs), null);
}

{
  const stale = window({ last_sleep_check_at: "2026-10-14T11:30:00.000Z", entered_at: "2026-10-14T11:00:00.000Z" });
  assert.equal(sleepWindows.connectivityOverride(stale, nowMs), "dead");
}

{
  const ending = window();
  assert.equal(sleepWindows.expireWindow(ending, Date.parse("2026-10-14T16:00:00.000Z")), true);
  assert.equal(ending.status, "ended");
}

{
  const rec = {
    agent_id: "host-a",
    tags: {},
    host_facts: {},
    last_seen_at: "2026-10-14T10:00:00.000Z",
    service_instances: [
      { service_type: "injecto", instance_key: "main", status: "live", last_seen_at: "2026-10-14T10:00:00.000Z" },
    ],
  };
  const item = portalModel.buildHostListItem(rec, {
    deadTimeoutMs: 90 * 1000,
    nowMs,
    sleepWindow: window(),
  });
  assert.equal(item.agent_status, "sleeping");
  assert.equal(item.service_counts.live, 1);
  assert.equal(item.service_counts.dead, 0);
  assert.equal(item.sleep.status, "sleeping");
  assert.equal(item.sleep.until, "2026-10-14T16:00:00.000Z");

  const awake = portalModel.buildHostListItem(rec, { deadTimeoutMs: 90 * 1000, nowMs });
  assert.equal(awake.agent_status, "dead");
  assert.equal(awake.sleep, null);
}

console.log("sleepWindows.test.js ok");
