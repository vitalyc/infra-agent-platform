/**
 * Local copy of a control-plane sleep window. The process stays up; outbound work
 * pauses until `until`, corrected by the last server_time skew.
 */
const fs = require("fs");
const path = require("path");
const { resolvePackageJobWorkBase } = require("./packageCommandJobRunner");

const SLEEP_CHECK_MS = 10 * 60 * 1000;
const WAKE_JITTER_MAX_MS = 60 * 1000;

function resolveSleepFile(configuredWorkDir) {
  const jobs = resolvePackageJobWorkBase(configuredWorkDir);
  const shared = path.basename(jobs) === "jobs" ? path.dirname(jobs) : jobs;
  return path.join(shared, "sleep-window.json");
}

function parseIso(value) {
  const ms = Date.parse(value || "");
  return Number.isFinite(ms) ? ms : NaN;
}

function normalizeDirective(raw) {
  if (!raw || typeof raw !== "object") return null;
  const windowId = String(raw.window_id || "").trim();
  const startsAt = String(raw.starts_at || "").trim();
  const until = String(raw.until || "").trim();
  if (!windowId || !Number.isFinite(parseIso(startsAt)) || !Number.isFinite(parseIso(until))) return null;
  if (parseIso(until) <= parseIso(startsAt)) return null;
  return {
    window_id: windowId,
    starts_at: new Date(parseIso(startsAt)).toISOString(),
    until: new Date(parseIso(until)).toISOString(),
  };
}

function loadWindow(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const directive = normalizeDirective(raw);
    if (!directive) return null;
    const skew = Number(raw.skew_ms);
    return {
      ...directive,
      skew_ms: Number.isFinite(skew) ? skew : 0,
    };
  } catch {
    return null;
  }
}

function saveWindow(filePath, state) {
  if (!filePath || !state) return;
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state), "utf8");
  fs.renameSync(tmp, filePath);
}

function clearWindow(filePath) {
  if (!filePath) return;
  try {
    fs.unlinkSync(filePath);
  } catch (e) {
    if (!e || e.code !== "ENOENT") throw e;
  }
}

/** serverNow - localNow. Add this to a local timestamp to estimate server time. */
function skewMsFromServerTime(serverTimeIso, nowMs = Date.now()) {
  const serverMs = parseIso(serverTimeIso);
  if (!Number.isFinite(serverMs)) return 0;
  return serverMs - nowMs;
}

/** Local clock time at which a server instant should fire. */
function localDeadlineMs(iso, skewMs) {
  const ms = parseIso(iso);
  if (!Number.isFinite(ms)) return NaN;
  return ms - (Number.isFinite(Number(skewMs)) ? Number(skewMs) : 0);
}

function withSkew(directive, serverTimeIso, nowMs = Date.now()) {
  const normalized = normalizeDirective(directive);
  if (!normalized) return null;
  return {
    ...normalized,
    skew_ms: skewMsFromServerTime(serverTimeIso, nowMs),
  };
}

/**
 * @returns {{ kind: "sleep", directive: object, serverTime: string|null }
 *   | { kind: "wake", serverTime: string|null }
 *   | { kind: "keep", serverTime: string|null }}
 */
function interpretSleepCheck(body) {
  if (!body || typeof body !== "object") return { kind: "keep", serverTime: null };
  const serverTime = typeof body.server_time === "string" ? body.server_time : null;
  if (body.action === "wake") return { kind: "wake", serverTime };
  if (body.action === "sleep") {
    const directive = normalizeDirective(body);
    if (!directive) return { kind: "wake", serverTime };
    return { kind: "sleep", directive, serverTime };
  }
  return { kind: "keep", serverTime };
}

function wakeJitterMs(randomFn = Math.random) {
  const roll = Number(randomFn());
  const unit = Number.isFinite(roll) ? Math.max(0, Math.min(0.999999, roll)) : 0;
  return Math.floor(unit * (WAKE_JITTER_MAX_MS + 1));
}

module.exports = {
  SLEEP_CHECK_MS,
  WAKE_JITTER_MAX_MS,
  resolveSleepFile,
  loadWindow,
  saveWindow,
  clearWindow,
  skewMsFromServerTime,
  localDeadlineMs,
  normalizeDirective,
  withSkew,
  interpretSleepCheck,
  wakeJitterMs,
};
