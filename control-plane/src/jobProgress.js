/**
 * Job transfer progress and staleness detection.
 *
 * Extracted from server.js so both can be unit tested: server.js runs main() on require and
 * exports nothing, so anything defined there is untestable by construction.
 */

const JOB_ACTIVE_STATUSES = new Set(["queued", "awaiting_user", "downloading", "running"]);
const JOB_TERMINAL_STATUSES = new Set(["succeeded", "failed", "user_rejected", "cancelled", "deferred"]);

/** No log line for this long means "probably hung" — only used when byte progress is unavailable. */
const JOB_NO_LOG_STALE_MS = 3 * 60 * 1000;
/** A transfer that moved no bytes for this long is genuinely stalled, however quiet its logs are. */
const JOB_NO_BYTES_STALE_MS = 90 * 1000;

function toNonNegativeNumber(v) {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function toShortString(v, max = 200) {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}

/**
 * Validate and normalize an agent-reported progress payload into the stored shape.
 * Percent is derived here (never trusted from the agent) so the UI cannot be fed a bogus bar.
 *
 * @param {object} payload
 * @param {string} [nowIso]
 */
function normalizeJobProgress(payload, nowIso) {
  const p = payload && typeof payload === "object" ? payload : {};
  const bytesDone = toNonNegativeNumber(p.bytes_done);
  const bytesTotal = toNonNegativeNumber(p.bytes_total);
  const percent =
    bytesDone != null && bytesTotal != null && bytesTotal > 0
      ? Math.min(100, Math.round((bytesDone / bytesTotal) * 1000) / 10)
      : null;

  return {
    at: nowIso || new Date().toISOString(),
    phase: toShortString(p.phase, 40) || "downloading",
    done: p.done === true,
    step_id: toShortString(p.step_id),
    step_index: toNonNegativeNumber(p.step_index),
    steps_total: toNonNegativeNumber(p.steps_total),
    files_done: toNonNegativeNumber(p.files_done),
    files_total: toNonNegativeNumber(p.files_total),
    bytes_done: bytesDone,
    bytes_total: bytesTotal,
    percent,
    current_file: toShortString(p.current_file),
    current_file_bytes: toNonNegativeNumber(p.current_file_bytes),
    current_file_total: toNonNegativeNumber(p.current_file_total),
    rate_bytes_per_sec: toNonNegativeNumber(p.rate_bytes_per_sec),
    eta_seconds: toNonNegativeNumber(p.eta_seconds),
    // OS process id of the spawned entry, once running — surfaced in the UI so an operator can
    // find it in Task Manager, and used server-side to spot a job whose process is already gone
    // (see getAssignmentsForAgent's active_job_pids: an agent that has no in-memory record of a
    // job it's nonetheless still shown as running — e.g. after an agent-service restart — checks
    // this pid and self-heals the job to a terminal state instead of leaving it stuck forever).
    pid: toNonNegativeNumber(p.pid),
  };
}

/**
 * Detect jobs stuck in a non-terminal state (agent lost, hung script, stalled transfer).
 *
 * A large download is legitimately silent for many minutes, so "no log activity" cannot be the
 * signal while bytes are moving. When the agent reports transfer progress we judge by that
 * instead: no bytes for JOB_NO_BYTES_STALE_MS is a real stall, and a healthy slow transfer is
 * never flagged.
 *
 * @param {object} job
 * @param {number} [nowMs] injectable clock for tests
 */
function assessJobStale(job, nowMs) {
  if (!job || !JOB_ACTIVE_STATUSES.has(String(job.status || ""))) {
    return { stale: false, stale_reason: null };
  }
  const now = Number.isFinite(nowMs) ? Number(nowMs) : Date.now();
  const status = String(job.status || "");
  const createdMs = Date.parse(job.created_at || "");

  // awaiting_user is intentionally silent until agent-ui responds (or auto-accepts). Do not use
  // the download/run timeout_seconds or the no-log heuristic here — approval can outlast both.
  if (status === "awaiting_user") {
    const policy = job.policy && typeof job.policy === "object" ? job.policy : {};
    const approvalSec =
      policy.user_approval_timeout_seconds != null ? Number(policy.user_approval_timeout_seconds) : 600;
    const windowSec = Number.isFinite(approvalSec) && approvalSec > 0 ? approvalSec : 600;
    if (Number.isFinite(createdMs) && now - createdMs > (windowSec + 120) * 1000) {
      return { stale: true, stale_reason: "exceeded_timeout" };
    }
    return { stale: false, stale_reason: null };
  }

  const timeoutSec = job.timeout_seconds != null ? Number(job.timeout_seconds) : 7200;
  if (Number.isFinite(createdMs) && now - createdMs > (timeoutSec + 60) * 1000) {
    return { stale: true, stale_reason: "exceeded_timeout" };
  }

  const progress = job.progress && typeof job.progress === "object" ? job.progress : null;
  const progressMs = progress ? Date.parse(progress.at || "") : NaN;
  if (progress && Number.isFinite(progressMs)) {
    if (progress.done === true) return { stale: false, stale_reason: null };
    if (now - progressMs > JOB_NO_BYTES_STALE_MS) {
      return { stale: true, stale_reason: "no_transfer_progress" };
    }
    return { stale: false, stale_reason: null };
  }

  const lastLogMs = Date.parse(job.last_log_at || job.updated_at || job.created_at || "");
  if (Number.isFinite(lastLogMs) && now - lastLogMs > JOB_NO_LOG_STALE_MS) {
    return { stale: true, stale_reason: "no_log_activity" };
  }
  return { stale: false, stale_reason: null };
}

module.exports = {
  JOB_ACTIVE_STATUSES,
  JOB_TERMINAL_STATUSES,
  JOB_NO_LOG_STALE_MS,
  JOB_NO_BYTES_STALE_MS,
  normalizeJobProgress,
  assessJobStale,
};
