const assert = require("node:assert/strict");
const path = require("node:path");
const { CancelSignal } = require(path.join(__dirname, "..", "src", "cancelSignal"));

// --- basic mark / isCancelled ----------------------------------------------

{
  const cs = new CancelSignal();
  assert.equal(cs.isCancelled("job-1"), false);
  cs.mark("job-1");
  assert.equal(cs.isCancelled("job-1"), true, "marked job reports cancelled");
  assert.equal(cs.isCancelled("job-2"), false, "unrelated job is unaffected");
  cs.mark("job-1"); // idempotent, must not throw
  assert.equal(cs.isCancelled("job-1"), true);
}

// --- job_id is compared as a string (assignment JSON round-trips as strings anyway) ------------

{
  const cs = new CancelSignal();
  cs.mark(42);
  assert.equal(cs.isCancelled("42"), true, "numeric and string ids are treated the same");
  assert.equal(cs.isCancelled(42), true);
}

// --- reconcile: only adds, never removes ------------------------------------

{
  const cs = new CancelSignal();
  cs.reconcile(["job-1", "job-2"]);
  assert.equal(cs.isCancelled("job-1"), true);
  assert.equal(cs.isCancelled("job-2"), true);

  // A later poll response that omits job-1 (e.g. reordered/partial) must not un-cancel it —
  // clearing only ever happens via the job runner's own clear(jobId) once it's truly done.
  cs.reconcile(["job-2"]);
  assert.equal(cs.isCancelled("job-1"), true, "reconcile never un-marks a job");

  cs.reconcile(null);
  cs.reconcile(undefined);
  cs.reconcile("not-an-array"); // must not throw
  assert.equal(cs.isCancelled("job-1"), true);
}

// --- clear ------------------------------------------------------------------

{
  const cs = new CancelSignal();
  cs.mark("job-1");
  cs.clear("job-1");
  assert.equal(cs.isCancelled("job-1"), false, "clear removes the mark");
  cs.clear("job-never-marked"); // must not throw
}

// --- waitForCancel: resolves once mark() is called, races cleanly against another promise -------

(async () => {
  {
    const cs = new CancelSignal();
    let resolved = false;
    const p = cs.waitForCancel("job-1").then(() => {
      resolved = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(resolved, false, "must not resolve before mark() is called");
    cs.mark("job-1");
    await p;
    assert.equal(resolved, true, "resolves once mark() fires");
  }

  {
    // Already-marked before waitForCancel is even called: must resolve immediately.
    const cs = new CancelSignal();
    cs.mark("job-1");
    let resolved = false;
    await cs.waitForCancel("job-1").then(() => {
      resolved = true;
    });
    assert.equal(resolved, true);
  }

  {
    // Simulates the approval-wait race: an operator approval never arrives, but a cancel does.
    const cs = new CancelSignal();
    const approvalNeverResolves = new Promise(() => {});
    const raceResult = Promise.race([
      approvalNeverResolves.then(() => "approved"),
      cs.waitForCancel("job-stuck").then(() => "cancelled"),
    ]);
    cs.mark("job-stuck");
    const winner = await raceResult;
    assert.equal(winner, "cancelled", "cancel signal wins the race when approval never comes");
  }

  {
    // Multiple concurrent waiters on the same job_id must all resolve.
    const cs = new CancelSignal();
    const waiters = [cs.waitForCancel("job-1"), cs.waitForCancel("job-1"), cs.waitForCancel("job-1")];
    cs.mark("job-1");
    await Promise.all(waiters);
  }

  console.log("cancelSignal.test.js: all assertions passed");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
