const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sleepControl = require(path.join(__dirname, "..", "src", "sleepControl"));

{
  const nowMs = Date.parse("2026-10-14T12:00:00.000Z");
  const skew = sleepControl.skewMsFromServerTime("2026-10-14T12:00:05.000Z", nowMs);
  assert.equal(skew, 5000);
  const localFire = sleepControl.localDeadlineMs("2026-10-14T16:00:00.000Z", skew);
  assert.equal(localFire, Date.parse("2026-10-14T15:59:55.000Z"));
}

{
  const interpreted = sleepControl.interpretSleepCheck({
    action: "sleep",
    server_time: "2026-10-14T12:00:00.000Z",
    window_id: "sleep-1",
    starts_at: "2026-10-14T12:00:00.000Z",
    until: "2026-10-14T16:00:00.000Z",
  });
  assert.equal(interpreted.kind, "sleep");
  assert.equal(interpreted.directive.window_id, "sleep-1");
  assert.equal(sleepControl.interpretSleepCheck({ action: "wake", server_time: "2026-10-14T12:00:00.000Z" }).kind, "wake");
}

{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-sleep-"));
  const file = sleepControl.resolveSleepFile(path.join(dir, "jobs"));
  const state = sleepControl.withSkew(
    {
      window_id: "sleep-9",
      starts_at: "2026-10-14T12:00:00.000Z",
      until: "2026-10-14T18:00:00.000Z",
    },
    "2026-10-14T12:00:01.000Z",
    Date.parse("2026-10-14T12:00:00.000Z"),
  );
  sleepControl.saveWindow(file, state);
  const loaded = sleepControl.loadWindow(file);
  assert.equal(loaded.window_id, "sleep-9");
  assert.equal(loaded.skew_ms, 1000);
  assert.equal(path.basename(file), "sleep-window.json");
  sleepControl.clearWindow(file);
  assert.equal(sleepControl.loadWindow(file), null);
}

{
  assert.equal(sleepControl.wakeJitterMs(() => 0), 0);
  assert.equal(sleepControl.wakeJitterMs(() => 0.5), 30000);
}

console.log("sleepControl.test.js ok");
