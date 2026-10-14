const test = require("node:test");
const assert = require("node:assert/strict");
const { createTickGate } = require("../src/logUploadTickGate");

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("overlapping tick is skipped until the in-flight run finishes", async () => {
  let runs = 0;
  const gate = createTickGate(async () => {
    runs += 1;
    await delay(40);
  });

  const first = gate.tick();
  await delay(5);
  const second = await gate.tick();
  assert.equal(second.skipped, true);
  assert.equal(runs, 1);

  assert.equal((await first).skipped, false);
  assert.equal((await gate.tick()).skipped, false);
  assert.equal(runs, 2);
});

test("flush waits for in-flight tick then runs one extra tick", async () => {
  let runs = 0;
  const gate = createTickGate(async () => {
    runs += 1;
    await delay(40);
  });

  const first = gate.tick();
  await delay(5);
  assert.equal(runs, 1);
  assert.equal(await gate.flush({ timeoutMs: 2000 }), "ok");
  await first;
  assert.equal(runs, 2);
});

test("flush returns timeout when extra tick exceeds the cap", async () => {
  const gate = createTickGate(async () => delay(80));
  const outcome = await gate.flush({ extraTick: true, timeoutMs: 20 });
  assert.equal(outcome, "timeout");
  await delay(100);
});

test("runExclusive waits for in-flight tick then runs fn", async () => {
  let runs = 0;
  const gate = createTickGate(async () => {
    runs += 1;
    await delay(40);
  });

  const first = gate.tick();
  await delay(5);
  let exclusiveRan = false;
  await gate.runExclusive(async () => {
    exclusiveRan = true;
    assert.equal(runs, 1);
  });
  await first;
  assert.equal(exclusiveRan, true);
  assert.equal((await gate.tick()).skipped, false);
  assert.equal(runs, 2);
});
