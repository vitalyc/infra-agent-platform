const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);

const PM2_WIN_BIN_DIR = "C:\\pm2\\npm";
const PM2_WIN_HOME = "C:\\pm2\\home";

function resolvePm2Cmd() {
  if (process.platform === "win32") {
    const cmd = path.join(PM2_WIN_BIN_DIR, "pm2.cmd");
    if (fs.existsSync(cmd)) return cmd;
  }
  return "pm2";
}

function buildPm2Env() {
  const env = { ...process.env };
  if (process.platform === "win32") {
    if (env.Path && !env.Path.includes(PM2_WIN_BIN_DIR)) {
      env.Path = `${PM2_WIN_BIN_DIR};${env.Path}`;
    }
    env.PM2_HOME = PM2_WIN_HOME;
  }
  return env;
}

const AXM_COUNTER_KEYS = [
  "pm2_http_rpm",
  "pm2_http_p95_ms",
  "pm2_heap_used_mb",
  "pm2_heap_usage_pct",
  "pm2_loop_p95_ms",
];

const AXM_NAME_MAP = new Map([
  ["http", "pm2_http_rpm"],
  ["http p95 latency", "pm2_http_p95_ms"],
  ["http latency p95", "pm2_http_p95_ms"],
  ["used heap size", "pm2_heap_used_mb"],
  ["heap used", "pm2_heap_used_mb"],
  ["heap usage", "pm2_heap_usage_pct"],
  ["event loop latency p95", "pm2_loop_p95_ms"],
  ["event loop p95", "pm2_loop_p95_ms"],
]);

const AXM_TYPE_MAP = new Map([
  ["internal/http/meter", "pm2_http_rpm"],
  ["internal/v8/heap/used", "pm2_heap_used_mb"],
  ["internal/v8/heap/usage", "pm2_heap_usage_pct"],
  ["internal/libuv/latency/p95", "pm2_loop_p95_ms"],
]);

function normalizeAxmName(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function readAxmValue(entry) {
  if (entry == null) return null;
  if (typeof entry === "number") return Number.isFinite(entry) ? entry : null;
  const raw = typeof entry === "object" ? entry.value : entry;
  if (raw == null || raw === "" || raw === "N/A") return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) ? n : null;
}

function roundAxmValue(key, n) {
  const digits = key.endsWith("_ms") ? 2 : 1;
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function resolveAxmCounterKey(name, entry) {
  const fromName = AXM_NAME_MAP.get(normalizeAxmName(name));
  if (fromName) return fromName;
  const type = entry && typeof entry === "object" ? String(entry.type || "").trim() : "";
  return AXM_TYPE_MAP.get(type) || null;
}

/** Flatten PM2 `pm2_env.axm_monitor` into stable numeric counter keys. Omits missing/N/A. */
function extractAxmCounters(axmMonitor) {
  const out = {};
  if (!axmMonitor || typeof axmMonitor !== "object" || Array.isArray(axmMonitor)) return out;
  for (const [name, entry] of Object.entries(axmMonitor)) {
    const key = resolveAxmCounterKey(name, entry);
    if (!key || Object.prototype.hasOwnProperty.call(out, key)) continue;
    const n = readAxmValue(entry);
    if (n == null) continue;
    out[key] = roundAxmValue(key, n);
  }
  return out;
}

function normalizePm2Process(raw) {
  if (!raw || typeof raw !== "object") return null;
  const env = raw.pm2_env && typeof raw.pm2_env === "object" ? raw.pm2_env : {};
  const name = String(raw.name || env.name || "").trim();
  const pid = Number(raw.pid);
  if (!name || !Number.isFinite(pid) || pid <= 0) return null;
  const cwd = String(env.pm_cwd || env.cwd || "").trim();
  if (!cwd) return null;
  return {
    name,
    pm_id: Number(raw.pm_id),
    pid,
    cwd,
    status: String(env.status || raw.status || "").trim(),
    pm_uptime: env.pm_uptime,
    restart_time: env.restart_time,
    unstable_restarts: env.unstable_restarts,
    instances: Number(env.instances) || 1,
    exec_mode: String(env.exec_mode || "").trim(),
    node_app_instance: env.NODE_APP_INSTANCE,
    out_log: String(env.pm_out_log_path || "").trim(),
    err_log: String(env.pm_err_log_path || "").trim(),
    version: env.version != null ? String(env.version) : null,
    monit: raw.monit && typeof raw.monit === "object" ? raw.monit : null,
    axm_counters: extractAxmCounters(env.axm_monitor || raw.axm_monitor),
  };
}

function buildPm2SpawnOpts(extra) {
  const opts = {
    env: buildPm2Env(),
    windowsHide: true,
    ...extra,
  };
  // Node 20+ on Windows rejects execFile/spawn of .cmd/.bat without a shell (EINVAL).
  if (process.platform === "win32") opts.shell = true;
  return opts;
}

async function execPm2Jlist() {
  const pm2Cmd = resolvePm2Cmd();
  try {
    const { stdout } = await execFileAsync(
      pm2Cmd,
      ["jlist"],
      buildPm2SpawnOpts({
        maxBuffer: 50 * 1024 * 1024,
        timeout: 30_000,
      }),
    );
    const trimmed = String(stdout || "").trim();
    if (!trimmed) return { ok: true, processes: [] };
    const parsed = JSON.parse(trimmed);
    const rows = Array.isArray(parsed) ? parsed : [];
    const processes = rows.map(normalizePm2Process).filter(Boolean);
    return { ok: true, processes };
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    return { ok: false, error: msg, processes: [] };
  }
}

module.exports = {
  resolvePm2Cmd,
  buildPm2Env,
  buildPm2SpawnOpts,
  normalizePm2Process,
  execPm2Jlist,
  extractAxmCounters,
  AXM_COUNTER_KEYS,
};
