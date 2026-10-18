/**
 * One-time sleep windows. The agent process stays up and keeps a cheap keepalive.
 * Weekly rules live in sleepSchedules.js and are resolved into the same window shape.
 *
 * One open one-time record per host. A multi-host Sleep now shares batch_id.
 */

const SLEEP_CHECK_INTERVAL_MS = 10 * 60 * 1000;
const SLEEP_CHECK_STALE_MS = SLEEP_CHECK_INTERVAL_MS * 2;
const LIST_TERMINAL_MS = 24 * 60 * 60 * 1000;
const RETAIN_TERMINAL_MS = 7 * 24 * 60 * 60 * 1000;
const OPEN_STATUSES = new Set(["scheduled", "sleeping"]);

function parseIso(value) {
  const ms = Date.parse(value || "");
  return Number.isFinite(ms) ? ms : NaN;
}

function normalizeStored(raw) {
  if (!raw || typeof raw !== "object") return null;
  const windowId = String(raw.window_id || "").trim();
  const agentId = String(raw.agent_id || "").trim();
  const startsAt = String(raw.starts_at || "").trim();
  const until = String(raw.until || "").trim();
  const status = String(raw.status || "").trim();
  if (!windowId || !agentId) return null;
  if (!Number.isFinite(parseIso(startsAt)) || !Number.isFinite(parseIso(until))) return null;
  if (!OPEN_STATUSES.has(status) && status !== "ended" && status !== "woken") return null;
  return {
    window_id: windowId,
    batch_id: raw.batch_id != null && String(raw.batch_id).trim() ? String(raw.batch_id).trim() : null,
    agent_id: agentId,
    starts_at: new Date(parseIso(startsAt)).toISOString(),
    until: new Date(parseIso(until)).toISOString(),
    timezone: raw.timezone != null && String(raw.timezone).trim() ? String(raw.timezone).trim().slice(0, 80) : null,
    status,
    deferred_reason: raw.deferred_reason === "in_flight_job" ? "in_flight_job" : null,
    last_sleep_check_at: raw.last_sleep_check_at && Number.isFinite(parseIso(raw.last_sleep_check_at))
      ? new Date(parseIso(raw.last_sleep_check_at)).toISOString()
      : null,
    entered_at: raw.entered_at && Number.isFinite(parseIso(raw.entered_at))
      ? new Date(parseIso(raw.entered_at)).toISOString()
      : null,
    created_at: raw.created_at && Number.isFinite(parseIso(raw.created_at))
      ? new Date(parseIso(raw.created_at)).toISOString()
      : new Date(parseIso(startsAt)).toISOString(),
    updated_at: raw.updated_at && Number.isFinite(parseIso(raw.updated_at))
      ? new Date(parseIso(raw.updated_at)).toISOString()
      : new Date(parseIso(startsAt)).toISOString(),
  };
}

function loadState(data) {
  const source = data && typeof data === "object" ? data : {};
  let sleepSeq = Number.isFinite(Number(source.sleep_seq)) ? Number(source.sleep_seq) : 1;
  let sleepBatchSeq = Number.isFinite(Number(source.sleep_batch_seq)) ? Number(source.sleep_batch_seq) : 1;
  const windows = [];
  const rows = Array.isArray(source.sleep_windows) ? source.sleep_windows : [];
  for (const raw of rows) {
    const w = normalizeStored(raw);
    if (!w) continue;
    windows.push(w);
    const idMatch = /^sleep-(\d+)$/.exec(w.window_id);
    if (idMatch) sleepSeq = Math.max(sleepSeq, Number(idMatch[1]) + 1);
    const batchMatch = /^sleep-batch-(\d+)$/.exec(String(w.batch_id || ""));
    if (batchMatch) sleepBatchSeq = Math.max(sleepBatchSeq, Number(batchMatch[1]) + 1);
  }
  return { windows, sleepSeq: Math.max(1, sleepSeq), sleepBatchSeq: Math.max(1, sleepBatchSeq) };
}

function publicWindow(w) {
  return {
    window_id: w.window_id,
    batch_id: w.batch_id,
    agent_id: w.agent_id,
    starts_at: w.starts_at,
    until: w.until,
    timezone: w.timezone,
    status: w.status,
    deferred_reason: w.deferred_reason,
    last_sleep_check_at: w.last_sleep_check_at,
    entered_at: w.entered_at,
    created_at: w.created_at,
    updated_at: w.updated_at,
  };
}

/** Flip an open window to ended once `until` has passed. Returns true when mutated. */
function expireWindow(w, nowMs) {
  if (!w || !OPEN_STATUSES.has(w.status)) return false;
  const until = parseIso(w.until);
  if (!Number.isFinite(until) || until > nowMs) return false;
  w.status = "ended";
  w.deferred_reason = null;
  w.updated_at = new Date(nowMs).toISOString();
  return true;
}

function isOpen(w, nowMs) {
  if (!w || !OPEN_STATUSES.has(w.status)) return false;
  const until = parseIso(w.until);
  return Number.isFinite(until) && until > nowMs;
}

/** Hold queued jobs once the window has started and has not been woken or ended. */
function blocksJobs(w, nowMs) {
  if (!isOpen(w, nowMs)) return false;
  const start = parseIso(w.starts_at);
  return Number.isFinite(start) && nowMs >= start;
}

/**
 * Portal connectivity while the agent has entered sleep.
 * "sleeping" — keepalive heartbeat is still inside the normal dead timeout.
 * "dead" — heartbeats stopped, so the host is offline even if the window has not ended.
 * null — use the normal heartbeat live/dead rule.
 */
function connectivityOverride(w, nowMs, lastSeenAt, deadTimeoutMs = 90 * 1000) {
  if (!w || w.status !== "sleeping") return null;
  const until = parseIso(w.until);
  if (!Number.isFinite(until) || until <= nowMs) return null;
  const seen = typeof lastSeenAt === "number" ? lastSeenAt : parseIso(lastSeenAt);
  const timeout = Number(deadTimeoutMs);
  const staleMs = Number.isFinite(timeout) && timeout > 0 ? timeout : 90 * 1000;
  if (!Number.isFinite(seen) || nowMs - seen >= staleMs) return "dead";
  return "sleeping";
}

/**
 * A sleeping keepalive updates CPU, memory, and uptime only.
 * Disk and everything else already on the host stay as they were.
 */
function mergeSleepingHostStatus(prev, incoming) {
  const prevStatus = prev && typeof prev === "object" ? prev : {};
  const prevSystem = prevStatus.system && typeof prevStatus.system === "object" ? prevStatus.system : {};
  const nextStatus = incoming && typeof incoming === "object" ? incoming : {};
  const nextSystem = nextStatus.system && typeof nextStatus.system === "object" ? nextStatus.system : {};
  return {
    ...prevStatus,
    health: nextStatus.health || prevStatus.health || { status: "ok" },
    uptime_seconds: nextStatus.uptime_seconds != null ? nextStatus.uptime_seconds : prevStatus.uptime_seconds ?? null,
    system: {
      ...prevSystem,
      collected_at: nextSystem.collected_at || prevSystem.collected_at || null,
      cpu_percent: nextSystem.cpu_percent != null ? nextSystem.cpu_percent : prevSystem.cpu_percent ?? null,
      memory: nextSystem.memory || prevSystem.memory || null,
      disk: Array.isArray(prevSystem.disk) ? prevSystem.disk : [],
    },
  };
}

/** Host-list annotation for an upcoming or active window. */
function hostSleepView(w, nowMs) {
  if (!isOpen(w, nowMs)) return null;
  return {
    window_id: w.window_id,
    batch_id: w.batch_id,
    status: w.status,
    starts_at: w.starts_at,
    until: w.until,
    timezone: w.timezone,
    deferred_reason: w.deferred_reason,
  };
}

function directiveFor(w, nowMs) {
  if (!isOpen(w, nowMs)) return null;
  return {
    window_id: w.window_id,
    starts_at: w.starts_at,
    until: w.until,
  };
}

function shouldList(w, nowMs) {
  if (OPEN_STATUSES.has(w.status) && isOpen(w, nowMs)) return true;
  if (OPEN_STATUSES.has(w.status)) return false;
  const updated = parseIso(w.updated_at) || 0;
  return nowMs - updated < LIST_TERMINAL_MS;
}

function shouldRetain(w, nowMs) {
  if (OPEN_STATUSES.has(w.status)) return true;
  const updated = parseIso(w.updated_at) || parseIso(w.created_at) || 0;
  return nowMs - updated < RETAIN_TERMINAL_MS;
}

function validateCreate({ startsAt, until, nowMs }) {
  let startMs = parseIso(startsAt);
  const untilMs = parseIso(until);
  if (!Number.isFinite(startMs) || !Number.isFinite(untilMs) || untilMs <= nowMs || untilMs <= startMs) {
    return { ok: false, error: "invalid_window" };
  }
  if (startMs < nowMs) startMs = nowMs;
  return { ok: true, startMs, untilMs };
}

module.exports = {
  SLEEP_CHECK_INTERVAL_MS,
  SLEEP_CHECK_STALE_MS,
  OPEN_STATUSES,
  parseIso,
  normalizeStored,
  loadState,
  publicWindow,
  expireWindow,
  isOpen,
  blocksJobs,
  connectivityOverride,
  mergeSleepingHostStatus,
  hostSleepView,
  directiveFor,
  shouldList,
  shouldRetain,
  validateCreate,
};
