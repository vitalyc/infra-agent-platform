/**
 * In-memory bridge between package_command jobs (waiting for approval)
 * and loopback HTTP from agent-ui.
 */

function approvalPromptFromJob(job) {
  const j = job && typeof job === "object" ? job : {};
  const policy = j.policy && typeof j.policy === "object" ? j.policy : {};
  const raw = policy.user_approval_prompt && typeof policy.user_approval_prompt === "object"
    ? policy.user_approval_prompt
    : policy.prompt && typeof policy.prompt === "object"
      ? policy.prompt
      : null;
  const title = raw && raw.title != null && String(raw.title).trim()
    ? String(raw.title).trim()
    : j.command_ref
      ? String(j.command_ref)
      : null;
  const description = raw && raw.description != null && String(raw.description).trim()
    ? String(raw.description).trim()
    : null;
  return { title, description };
}

class LocalUiBridge {
  constructor() {
    /** @type {Map<string, { job: object, settle: (v: string) => void, timeoutId: ReturnType<typeof setTimeout>, started: number, actionId: string }>} */
    this._waiters = new Map();
    /** @type {Map<string, string>} job_id -> actionId */
    this._byJobId = new Map();
    this._seq = 1;
    /** Global UI snooze: hide all pending cards until this time (ms); does not resolve approvals. */
    this._globalSnoozeUntil = 0;
    this._globalSnoozeResumePending = false;
  }

  _awaitingFingerprint() {
    return Array.from(this._waiters.values())
      .map((r) => (r.job && r.job.job_id ? String(r.job.job_id) : ""))
      .filter(Boolean)
      .sort()
      .join("|");
  }

  /**
   * @param {object} job assignment payload (must include job_id, command_ref, …)
   * @param {number} timeoutMs
   * @returns {Promise<'approve'|'cancel'|'defer'|'timeout'>}
   */
  waitForPackageJobApproval(job, timeoutMs) {
    const jobId = job && job.job_id ? String(job.job_id) : "";
    if (!jobId) return Promise.reject(new Error("job_id_required"));
    if (this._byJobId.has(jobId)) return Promise.reject(new Error("job_already_awaiting_ui"));

    const actionId = `act-${this._seq++}`;
    return new Promise((resolve) => {
      const timeoutId = setTimeout(() => {
        this._complete(actionId, "timeout");
      }, Math.max(5000, Number(timeoutMs) || 3600000));

      const rec = {
        job,
        settle: resolve,
        timeoutId,
        started: Date.now(),
        actionId,
        approvalTimeoutMs: Math.max(5000, Number(timeoutMs) || 600000),
      };
      this._waiters.set(actionId, rec);
      this._byJobId.set(jobId, actionId);
      const ts = new Date().toISOString();
      // eslint-disable-next-line no-console
      console.log(
        `[agent-ui] ts=${ts} event=pending_action_created action=${actionId} job=${jobId} ref=${job.command_ref || ""}`,
      );
    });
  }

  _complete(actionId, decision) {
    const rec = this._waiters.get(actionId);
    if (!rec) return false;
    clearTimeout(rec.timeoutId);
    this._waiters.delete(actionId);
    const jid = rec.job && rec.job.job_id ? String(rec.job.job_id) : "";
    if (jid) this._byJobId.delete(jid);
    const ts = new Date().toISOString();
    // eslint-disable-next-line no-console
    console.log(
      `[agent-ui] ts=${ts} user_choice=${decision} action=${actionId} job=${jid} (approval settled; package job runner updates control plane)`,
    );
    rec.settle(decision);
    return true;
  }

  approve(actionId) {
    return this._complete(String(actionId || ""), "approve");
  }

  cancel(actionId) {
    return this._complete(String(actionId || ""), "cancel");
  }

  defer(actionId) {
    return this._complete(String(actionId || ""), "defer");
  }

  /**
   * Snooze the entire pending queue in the UI only; does not resolve any approval promise.
   * @param {number} minutes clamped 1..120
   * @returns {{ ok: boolean, postponed_until?: string, postponed_minutes?: number, awaiting_count?: number, error?: string }}
   */
  postponeEntireQueue(minutes) {
    if (this._waiters.size === 0) return { ok: false, error: "queue_empty" };
    const m = Math.max(1, Math.min(120, Number(minutes) || 10));
    const startedAt = Date.now();
    this._globalSnoozeUntil = startedAt + m * 60 * 1000;
    this._globalSnoozeResumePending = true;
    const until = new Date(this._globalSnoozeUntil).toISOString();
    const fp = this._awaitingFingerprint();
    const ts = new Date(startedAt).toISOString();
    const n = this._waiters.size;
    // eslint-disable-next-line no-console
    console.log(
      `[agent-ui] ts=${ts} user_choice=postpone_queue minutes=${m} snooze_until=${until} awaiting_count=${n} jobs=${fp} ` +
        `(local UI snooze only — control plane unchanged; all approvals still pending)`,
    );
    return { ok: true, postponed_until: until, postponed_minutes: m, awaiting_count: n };
  }

  /**
   * @returns {{
   *   actions: object[],
   *   queue_snoozed_until: string | null,
   *   queue_snoozed_minutes: number | null,
   *   awaiting_count: number,
   *   awaiting_fingerprint: string,
   * }}
   */
  getPendingState() {
    const now = Date.now();
    if (this._globalSnoozeUntil > 0 && now >= this._globalSnoozeUntil) {
      if (this._globalSnoozeResumePending) {
        this._globalSnoozeResumePending = false;
        const ts = new Date().toISOString();
        const fp = this._awaitingFingerprint();
        // eslint-disable-next-line no-console
        console.log(
          `[agent-ui] ts=${ts} event=queue_snooze_ended jobs=${fp} awaiting_count=${this._waiters.size} (tasks visible in pending list again)`,
        );
      }
      this._globalSnoozeUntil = 0;
    }

    const awaiting_fingerprint = this._awaitingFingerprint();
    const awaiting_count = this._waiters.size;

    if (this._globalSnoozeUntil > 0 && now < this._globalSnoozeUntil) {
      const remainingMin = Math.max(1, Math.ceil((this._globalSnoozeUntil - now) / 60_000));
      return {
        actions: [],
        queue_snoozed_until: new Date(this._globalSnoozeUntil).toISOString(),
        queue_snoozed_minutes: remainingMin,
        awaiting_count,
        awaiting_fingerprint,
      };
    }

    const actions = Array.from(this._waiters.values()).map((rec) => {
      const j = rec.job || {};
      const entry = j.entry && typeof j.entry === "object" ? j.entry : {};
      const pkg = j.package && typeof j.package === "object" ? j.package : {};
      const policy = j.policy && typeof j.policy === "object" ? j.policy : {};
      const prompt = approvalPromptFromJob(j);
      const timeoutMs = rec.approvalTimeoutMs || 600000;
      const autoAcceptAt = new Date(rec.started + timeoutMs).toISOString();
      const secondsRemaining = Math.max(0, Math.ceil((rec.started + timeoutMs - now) / 1000));
      const autoAcceptOnTimeout = policy.user_approval_auto_accept_on_timeout !== false;
      const summaryLines = [
        prompt.description ? `About: ${prompt.description}` : null,
        `Command: ${j.command_ref || "?"}`,
        `Entry: ${entry.relative_path || "?"}`,
        `Package: ${pkg.package_key || "?"}`,
        `Disruptive: ${Boolean(j.disruptive)}`,
        autoAcceptOnTimeout
          ? `Auto-accept: ${secondsRemaining}s remaining (no response → run automatically)`
          : `Expires: ${secondsRemaining}s remaining (no response → job fails)`,
      ].filter(Boolean);
      return {
        id: rec.actionId,
        kind: "package_command",
        job_id: j.job_id || null,
        command_ref: j.command_ref || null,
        package_key: pkg.package_key || null,
        disruptive: Boolean(j.disruptive),
        title: prompt.title || "Package command pending approval",
        description: prompt.description || null,
        summary: summaryLines.join("\n"),
        created_at: new Date(rec.started).toISOString(),
        approval_timeout_seconds: Math.floor(timeoutMs / 1000),
        auto_accept_at: autoAcceptAt,
        seconds_until_auto_accept: secondsRemaining,
        auto_accept_on_timeout: autoAcceptOnTimeout,
      };
    });

    return {
      actions,
      queue_snoozed_until: null,
      queue_snoozed_minutes: null,
      awaiting_count,
      awaiting_fingerprint,
    };
  }
}

module.exports = { LocalUiBridge };
