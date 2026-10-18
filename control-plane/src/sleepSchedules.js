/**
 * Weekly sleep rules for Windows injectors, plus the resolution of a rule
 * and a one-time Sleep now into the single window the agent understands.
 *
 * Days are 1–7, Monday–Sunday, in UTC. A window that crosses midnight starts
 * on the selected day and ends the next morning.
 */

const path = require("path");
const sleepWindows = require("./sleepWindows");
const commandsPlatform = require(path.join(__dirname, "..", "..", "lib", "commands-platform.js"));

const DAY_MS = 24 * 60 * 60 * 1000;
const PRESETS = {
  "30m": 30 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "4h": 4 * 60 * 60 * 1000,
};

function parseHm(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || "").trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

function weekdayMonday(ms) {
  const dow = new Date(ms).getUTCDay();
  return dow === 0 ? 7 : dow;
}

function normalizeDays(days) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(days) ? days : []) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 7 || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  out.sort((a, b) => a - b);
  return out;
}

function isWindowsHost(hostFacts) {
  return commandsPlatform.platformFromHostFacts(hostFacts) === commandsPlatform.PLATFORM_WIN;
}

function normalizeSchedule(raw) {
  if (!raw || typeof raw !== "object") return null;
  const scheduleId = String(raw.schedule_id || "").trim();
  const name = String(raw.name || "").trim().slice(0, 80);
  const days = normalizeDays(raw.days);
  const sleepAt = parseHm(raw.sleep_at);
  const wakeAt = parseHm(raw.wake_at);
  if (!scheduleId || !name || !days.length || sleepAt == null || wakeAt == null || sleepAt === wakeAt) return null;
  const agentIds = [];
  const seen = new Set();
  for (const id of Array.isArray(raw.agent_ids) ? raw.agent_ids : []) {
    const agentId = String(id || "").trim();
    if (!agentId || seen.has(agentId)) continue;
    seen.add(agentId);
    agentIds.push(agentId);
  }
  return {
    schedule_id: scheduleId,
    name,
    days,
    sleep_at: String(raw.sleep_at).trim(),
    wake_at: String(raw.wake_at).trim(),
    enabled: raw.enabled !== false,
    agent_ids: agentIds,
    created_at: raw.created_at && Number.isFinite(sleepWindows.parseIso(raw.created_at))
      ? new Date(sleepWindows.parseIso(raw.created_at)).toISOString()
      : new Date(0).toISOString(),
    updated_at: raw.updated_at && Number.isFinite(sleepWindows.parseIso(raw.updated_at))
      ? new Date(sleepWindows.parseIso(raw.updated_at)).toISOString()
      : new Date(0).toISOString(),
  };
}

function loadState(data) {
  const source = data && typeof data === "object" ? data : {};
  let scheduleSeq = Number.isFinite(Number(source.sleep_schedule_seq)) ? Number(source.sleep_schedule_seq) : 1;
  const schedules = [];
  for (const raw of Array.isArray(source.sleep_schedules) ? source.sleep_schedules : []) {
    const row = normalizeSchedule(raw);
    if (!row) continue;
    schedules.push(row);
    const match = /^sched-(\d+)$/.exec(row.schedule_id);
    if (match) scheduleSeq = Math.max(scheduleSeq, Number(match[1]) + 1);
  }
  const holds = [];
  for (const raw of Array.isArray(source.sleep_holds) ? source.sleep_holds : []) {
    const agentId = raw && String(raw.agent_id || "").trim();
    const until = raw && sleepWindows.parseIso(raw.until);
    if (!agentId || !Number.isFinite(until)) continue;
    holds.push({ agent_id: agentId, until: new Date(until).toISOString() });
  }
  const acks = [];
  for (const raw of Array.isArray(source.sleep_acks) ? source.sleep_acks : []) {
    const agentId = raw && String(raw.agent_id || "").trim();
    const windowId = raw && String(raw.window_id || "").trim();
    const phase = raw && String(raw.phase || "").trim();
    const at = raw && sleepWindows.parseIso(raw.at);
    if (!agentId || !windowId || (phase !== "enter" && phase !== "deferred")) continue;
    if (!Number.isFinite(at)) continue;
    acks.push({ agent_id: agentId, window_id: windowId, phase, at: new Date(at).toISOString() });
  }
  return { schedules, holds, acks, scheduleSeq: Math.max(1, scheduleSeq) };
}

function publicSchedule(row) {
  return {
    schedule_id: row.schedule_id,
    name: row.name,
    days: row.days.slice(),
    sleep_at: row.sleep_at,
    wake_at: row.wake_at,
    enabled: row.enabled !== false,
    agent_ids: row.agent_ids.slice(),
    machine_count: row.agent_ids.length,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function validateDraft(body) {
  const name = body && String(body.name || "").trim().slice(0, 80);
  const days = normalizeDays(body && body.days);
  const sleepAt = parseHm(body && body.sleep_at);
  const wakeAt = parseHm(body && body.wake_at);
  if (!name || !days.length || sleepAt == null || wakeAt == null || sleepAt === wakeAt) {
    return { ok: false, error: "invalid_schedule" };
  }
  return {
    ok: true,
    name,
    days,
    sleep_at: String(body.sleep_at).trim(),
    wake_at: String(body.wake_at).trim(),
  };
}

/** Current occurrence, if `now` is inside one, and the next start after `now`. */
function occurrence(schedule, nowMs) {
  const sleepMin = parseHm(schedule && schedule.sleep_at);
  const wakeMin = parseHm(schedule && schedule.wake_at);
  if (sleepMin == null || wakeMin == null || sleepMin === wakeMin) return { current: null, next: null };
  const durationMs = (wakeMin > sleepMin ? wakeMin - sleepMin : 24 * 60 - sleepMin + wakeMin) * 60 * 1000;
  const days = new Set(normalizeDays(schedule.days));
  const now = new Date(nowMs);
  const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  let current = null;
  let next = null;
  for (let offset = -1; offset <= 14; offset += 1) {
    const startDay = todayStart + offset * DAY_MS;
    if (!days.has(weekdayMonday(startDay))) continue;
    const start = startDay + sleepMin * 60 * 1000;
    const end = start + durationMs;
    if (nowMs >= start && nowMs < end) current = { start, end };
    else if (start > nowMs && !next) next = { start, end };
  }
  return { current, next };
}

function scheduleWindowId(scheduleId, startMs) {
  return `sched-${scheduleId}-${startMs}`;
}

function presetUntilMs(preset, nowMs) {
  const key = String(preset || "").trim();
  if (Object.prototype.hasOwnProperty.call(PRESETS, key)) return nowMs + PRESETS[key];
  if (key === "tomorrow") {
    const now = new Date(nowMs);
    return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  }
  return NaN;
}

/**
 * The one concrete window an agent should follow.
 * A manual wake sets `holdUntil` to the end of the schedule occurrence so that
 * same occurrence does not start again. Sleep now still applies on top.
 */
function resolveSleep({ agentId, nowMs, schedules, onceWindow, holdUntil, ack }) {
  const onceOpen = onceWindow && sleepWindows.isOpen(onceWindow, nowMs) ? onceWindow : null;
  const sched = (Array.isArray(schedules) ? schedules : []).find(
    (row) => row && row.enabled !== false && Array.isArray(row.agent_ids) && row.agent_ids.includes(agentId),
  ) || null;
  const occ = sched ? occurrence(sched, nowMs) : { current: null, next: null };
  const holdMs = sleepWindows.parseIso(holdUntil);
  const held = Number.isFinite(holdMs) && nowMs < holdMs;
  const currentHeld = Boolean(occ.current && held && holdMs >= occ.current.end);

  let startMs = null;
  let endMs = null;
  let windowId = null;
  let batchId = null;
  let scheduleId = null;

  if (onceOpen) {
    startMs = sleepWindows.parseIso(onceOpen.starts_at);
    endMs = sleepWindows.parseIso(onceOpen.until);
    windowId = onceOpen.window_id;
    batchId = onceOpen.batch_id || null;
  }

  if (occ.current && !currentHeld) {
    if (endMs == null || occ.current.end > endMs) endMs = occ.current.end;
    if (startMs == null || occ.current.start < startMs) startMs = occ.current.start;
    if (!windowId) {
      windowId = scheduleWindowId(sched.schedule_id, occ.current.start);
      batchId = sched.schedule_id;
      scheduleId = sched.schedule_id;
    } else {
      scheduleId = sched.schedule_id;
    }
  }

  if (endMs == null) {
    if (!onceOpen && sched && occ.next && (!occ.current || currentHeld)) {
      startMs = occ.next.start;
      endMs = occ.next.end;
      windowId = scheduleWindowId(sched.schedule_id, occ.next.start);
      batchId = sched.schedule_id;
      scheduleId = sched.schedule_id;
    } else {
      return null;
    }
  }

  const active = nowMs >= startMs && nowMs < endMs;
  let status = "scheduled";
  let deferred = null;
  if (active && onceOpen && onceOpen.window_id === windowId) {
    if (onceOpen.status === "sleeping") status = "sleeping";
    if (onceOpen.deferred_reason === "in_flight_job") deferred = "in_flight_job";
  }
  if (ack && ack.window_id === windowId) {
    if (ack.phase === "deferred") deferred = "in_flight_job";
    else if (active && ack.phase === "enter") {
      status = "sleeping";
      deferred = null;
    }
  }
  if (!active) {
    status = "scheduled";
    deferred = null;
  }

  return {
    window_id: windowId,
    batch_id: batchId,
    agent_id: agentId,
    starts_at: new Date(startMs).toISOString(),
    until: new Date(endMs).toISOString(),
    timezone: "UTC",
    status,
    deferred_reason: deferred,
    schedule_id: scheduleId,
    source: scheduleId && onceOpen ? "overlay" : scheduleId ? "schedule" : "once",
  };
}

module.exports = {
  DAY_MS,
  parseHm,
  weekdayMonday,
  normalizeDays,
  isWindowsHost,
  normalizeSchedule,
  loadState,
  publicSchedule,
  validateDraft,
  occurrence,
  scheduleWindowId,
  presetUntilMs,
  resolveSleep,
};
