/**
 * In-memory queue of HKCU / user-session tasks for the interactive launcher helper.
 * agent-service (SYSTEM) enqueues; agent-ui launcher (user session) completes.
 */

class SessionTaskBridge {
  constructor() {
    /** @type {Map<string, { task: object, settle: (v: object) => void, timeoutId: ReturnType<typeof setTimeout>, created: number }>} */
    this._pending = new Map();
    this._seq = 1;
  }

  /**
   * @param {object} task { kind, hive, values, job_id?, step_id? }
   * @param {number} timeoutMs
   * @returns {Promise<{ ok: boolean, error?: string, applied?: object }>}
   */
  enqueue(task, timeoutMs = 120000) {
    const taskId = `sess-${this._seq++}`;
    const payload = {
      task_id: taskId,
      kind: String((task && task.kind) || "registry_set"),
      hive: String((task && task.hive) || "hkcu_injecto"),
      values: task && task.values && typeof task.values === "object" ? { ...task.values } : {},
      job_id: task && task.job_id ? String(task.job_id) : null,
      step_id: task && task.step_id ? String(task.step_id) : null,
      created_at: new Date().toISOString(),
    };
    return new Promise((resolve) => {
      const timeoutId = setTimeout(() => {
        this._pending.delete(taskId);
        resolve({ ok: false, error: "session_task_timeout", task_id: taskId });
      }, Math.max(5000, Number(timeoutMs) || 120000));
      this._pending.set(taskId, {
        task: payload,
        settle: resolve,
        timeoutId,
        created: Date.now(),
      });
    });
  }

  listPending() {
    return Array.from(this._pending.values()).map((rec) => ({ ...rec.task }));
  }

  /**
   * @param {string} taskId
   * @param {{ ok: boolean, error?: string, applied?: object }} result
   */
  complete(taskId, result) {
    const id = String(taskId || "");
    const rec = this._pending.get(id);
    if (!rec) return { ok: false, error: "unknown_task" };
    clearTimeout(rec.timeoutId);
    this._pending.delete(id);
    const body = {
      ok: Boolean(result && result.ok),
      error: result && result.error ? String(result.error) : undefined,
      applied: result && result.applied && typeof result.applied === "object" ? result.applied : undefined,
      task_id: id,
    };
    rec.settle(body);
    return { ok: true };
  }
}

module.exports = { SessionTaskBridge };
