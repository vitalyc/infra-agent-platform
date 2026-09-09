const DEFAULT_FLUSH_TIMEOUT_MS = 20_000;

/**
 * Serialize periodic log-upload ticks: overlapping interval fires skip.
 * Shutdown flush waits for an in-flight tick, then runs one extra tick, with a timeout.
 *
 * @param {() => Promise<unknown>} runTick
 */
function createTickGate(runTick) {
  let current = null;

  function tick() {
    if (current) return Promise.resolve({ skipped: true });
    const p = Promise.resolve()
      .then(() => runTick())
      .finally(() => {
        if (current === p) current = null;
      });
    current = p;
    return p.then(
      () => ({ skipped: false }),
      (err) => {
        throw err;
      },
    );
  }

  /**
   * @param {{ extraTick?: boolean, timeoutMs?: number }} [opts]
   * @returns {Promise<"ok"|"timeout">}
   */
  async function flush(opts = {}) {
    const extraTick = opts.extraTick !== false;
    const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : DEFAULT_FLUSH_TIMEOUT_MS;

    const work = (async () => {
      if (current) {
        try {
          await current;
        } catch {
          // In-flight tick already logged by the runner.
        }
      }
      if (extraTick) {
        try {
          await tick();
        } catch {
          // Tick failures are logged by the runner.
        }
      }
    })();

    let timer;
    const timedOut = new Promise((resolve) => {
      timer = setTimeout(() => resolve("timeout"), timeoutMs);
    });
    try {
      return await Promise.race([work.then(() => "ok"), timedOut]);
    } finally {
      clearTimeout(timer);
    }
  }

  return { tick, flush };
}

module.exports = { createTickGate, DEFAULT_FLUSH_TIMEOUT_MS };
