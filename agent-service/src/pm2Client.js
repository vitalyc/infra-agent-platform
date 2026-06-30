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
  };
}

async function execPm2Jlist() {
  const pm2Cmd = resolvePm2Cmd();
  try {
    const { stdout } = await execFileAsync(pm2Cmd, ["jlist"], {
      env: buildPm2Env(),
      windowsHide: true,
      maxBuffer: 50 * 1024 * 1024,
      timeout: 30_000,
    });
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
  normalizePm2Process,
  execPm2Jlist,
};
