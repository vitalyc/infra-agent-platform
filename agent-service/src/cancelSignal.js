/**
 * Single-shot "has an operator asked to cancel job X" signal, agent-side.
 *
 * Analogous to LocalUiBridge's approval waiter, but much simpler: no request/response payload to
 * carry, just a boolean per job_id that, once set, stays set until the job runner explicitly
 * clears it (after the job has actually reached a terminal state and reported that to
 * control-plane). RAM-only, same tradeoff as LocalUiBridge: an agent restart mid-cancel loses the
 * in-memory flag, but nothing is silently lost — control-plane keeps `cancel_requested_at` on the
 * job and keeps re-listing it in `cancelled_job_ids` until the agent's own
 * `POST /jobs/{id}/result` confirms cancellation, so the *next* assignments poll after a restart
 * simply re-delivers it.
 *
 * Consumers (see server.js / packageCommandJobRunner.js / injectoRecipeJobRunner.js):
 *  - Approval-wait phase: race `waitForCancel(jobId)` against the operator-approval promise, so a
 *    cancel request can unblock a job that's stuck waiting on agent-ui with nobody there to answer
 *    (operators can postpone/reject a pending prompt, but there was previously no way for DevOps
 *    to reach in and cancel a prompt nobody is answering).
 *  - Download phase: materializeS3Tree / zip fetch invoke `isCancelled(jobId)` on every chunk (via
 *    checkInterrupt) so a multi-GB transfer aborts promptly instead of finishing the current file.
 *  - Execution phase: a fast poll (not gated by the single-in-flight-job flag, unlike the normal
 *    assignment poll) calls `reconcile()` with the server's `cancelled_job_ids`; the job runner's
 *    own ~1s execution ticker checks `isCancelled(jobId)` and kills the child process tree the
 *    moment it flips true.
 */
class CancelSignal {
  constructor() {
    /** @type {Set<string>} job_id -> present means cancelled */
    this._cancelled = new Set();
    /** @type {Map<string, Array<() => void>>} job_id -> pending waitForCancel resolvers */
    this._waiters = new Map();
  }

  isCancelled(jobId) {
    return this._cancelled.has(String(jobId));
  }

  /** Mark a job cancelled and resolve anyone racing `waitForCancel(jobId)`. Idempotent. */
  mark(jobId) {
    const id = String(jobId);
    if (this._cancelled.has(id)) return;
    this._cancelled.add(id);
    const waiters = this._waiters.get(id);
    if (waiters && waiters.length) {
      this._waiters.delete(id);
      for (const resolve of waiters) resolve();
    }
  }

  /**
   * Bulk-apply the server's current `cancelled_job_ids` list for this agent.
   *
   * Only ever ADDS — never removes. A job that already flipped to cancelled here must stay
   * cancelled even if a later, possibly-reordered poll response omits it (e.g. because the agent
   * already confirmed it and the server dropped it from the active list — clearing at that point
   * is the job runner's job via `clear()`, not this method's).
   */
  reconcile(cancelledJobIds) {
    if (!Array.isArray(cancelledJobIds)) return;
    for (const id of cancelledJobIds) this.mark(id);
  }

  /**
   * Resolves (never rejects) the first time `mark(jobId)` is called, or immediately if the job is
   * already marked. Intended to be raced via `Promise.race([approvalPromise, waitForCancel(id)])`.
   */
  waitForCancel(jobId) {
    const id = String(jobId);
    if (this._cancelled.has(id)) return Promise.resolve();
    return new Promise((resolve) => {
      let arr = this._waiters.get(id);
      if (!arr) {
        arr = [];
        this._waiters.set(id, arr);
      }
      arr.push(resolve);
    });
  }

  /** Call once a job has reached a terminal state and been confirmed to control-plane. */
  clear(jobId) {
    const id = String(jobId);
    this._cancelled.delete(id);
    this._waiters.delete(id); // any pending waiters already resolved via mark(); nothing to reject
  }
}

module.exports = { CancelSignal };
