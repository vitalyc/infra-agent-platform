const assert = require("node:assert/strict");
const path = require("node:path");
const sleepSchedules = require(path.join(__dirname, "..", "src", "sleepSchedules"));

const fridayEvening = Date.parse("2026-10-16T21:00:00.000Z");

{
  const sched = {
    schedule_id: "sched-1",
    name: "Nights",
    days: [5],
    sleep_at: "20:00",
    wake_at: "07:00",
    enabled: true,
    agent_ids: ["inj-1"],
  };
  const occ = sleepSchedules.occurrence(sched, fridayEvening);
  assert.equal(new Date(occ.current.start).toISOString(), "2026-10-16T20:00:00.000Z");
  assert.equal(new Date(occ.current.end).toISOString(), "2026-10-17T07:00:00.000Z");
}

{
  const sched = {
    schedule_id: "sched-1",
    name: "Nights",
    days: [1, 2, 3, 4, 5],
    sleep_at: "20:00",
    wake_at: "07:00",
    enabled: true,
    agent_ids: ["inj-1"],
  };
  const once = {
    window_id: "sleep-9",
    batch_id: "sleep-batch-1",
    agent_id: "inj-1",
    starts_at: "2026-10-16T20:30:00.000Z",
    until: "2026-10-16T22:00:00.000Z",
    status: "sleeping",
    deferred_reason: null,
  };
  const overlay = sleepSchedules.resolveSleep({
    agentId: "inj-1",
    nowMs: fridayEvening,
    schedules: [sched],
    onceWindow: once,
    holdUntil: null,
    ack: null,
  });
  assert.equal(overlay.until, "2026-10-17T07:00:00.000Z");
  assert.equal(overlay.window_id, "sleep-9");
  assert.equal(overlay.status, "sleeping");
}

{
  const sched = {
    schedule_id: "sched-1",
    name: "Nights",
    days: [5],
    sleep_at: "20:00",
    wake_at: "07:00",
    enabled: true,
    agent_ids: ["inj-1"],
  };
  const held = sleepSchedules.resolveSleep({
    agentId: "inj-1",
    nowMs: fridayEvening,
    schedules: [sched],
    onceWindow: null,
    holdUntil: "2026-10-17T07:00:00.000Z",
    ack: { window_id: "sched-sched-1-1", phase: "enter" },
  });
  assert.ok(held);
  assert.equal(held.starts_at, "2026-10-23T20:00:00.000Z");
  assert.equal(held.status, "scheduled");
}

{
  const until = sleepSchedules.presetUntilMs("tomorrow", Date.parse("2026-10-16T21:15:00.000Z"));
  assert.equal(new Date(until).toISOString(), "2026-10-17T00:00:00.000Z");
  assert.equal(sleepSchedules.isWindowsHost({ os_family: "windows" }), true);
  assert.equal(sleepSchedules.isWindowsHost({ os_family: "linux" }), false);
  assert.equal(sleepSchedules.isWindowsHost({}), false);
}

console.log("sleepSchedules.test.js ok");
