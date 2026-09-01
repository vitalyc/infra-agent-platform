/**
 * Spawn Windows executables with a hard timeout and process-tree kill.
 * Node's execFile `timeout` often leaves powershell.exe + WmiPrvSE alive on
 * Server 2022/2025 when WMI/CIM is stuck.
 */
const { spawn } = require("child_process");
const path = require("path");

function systemRoot() {
  return process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
}

function windowsDebugEnabled() {
  const v = String(process.env.WINDOWS_PROBE_DEBUG || process.env.AGENT_WINDOWS_DEBUG || "")
    .trim()
    .toLowerCase();
  return v === "1" || v === "true" || v === "yes" || v === "verbose";
}

function logWin32(event, fields) {
  const label = String(fields.label || "");
  const isPs = /powershell/i.test(label);
  const ms = Number(fields.ms);
  const slow = Number.isFinite(ms) && ms >= 1000;
  const bad = event === "timeout" || event === "killed" || event === "error" || event === "skip-inflight";
  const enoent = /ENOENT/i.test(String(fields.err || ""));
  if (enoent && !isPs && !windowsDebugEnabled()) return;
  if (!windowsDebugEnabled() && !isPs && !slow && !bad) return;
  const parts = Object.keys(fields)
    .filter((k) => fields[k] != null && fields[k] !== "")
    .map((k) => `${k}=${fields[k]}`);
  // eslint-disable-next-line no-console
  console.log(`[win32] ${event} ${parts.join(" ")}`);
}

function decodeChildOutput(stdout) {
  if (Buffer.isBuffer(stdout)) {
    if (stdout.length >= 2 && stdout[0] === 0xff && stdout[1] === 0xfe) {
      return stdout.toString("utf16le");
    }
    if (stdout.length >= 4 && stdout[1] === 0 && stdout[3] === 0) {
      return stdout.toString("utf16le");
    }
    return stdout.toString("utf8");
  }
  const text = String(stdout || "");
  if (text.includes("\0")) return Buffer.from(text, "latin1").toString("utf16le").replace(/\0/g, "");
  return text;
}

function killProcessTree(pid) {
  if (!pid || process.platform !== "win32") return;
  try {
    const child = spawn(`${systemRoot()}\\System32\\taskkill.exe`, ["/T", "/F", "/PID", String(pid)], {
      windowsHide: true,
      stdio: "ignore",
    });
    child.unref();
  } catch (_) {
    // ignore
  }
}

function execWindows(file, args, opts = {}) {
  const timeoutMs = opts.timeoutMs || 20_000;
  const maxBuffer = opts.maxBuffer || 20 * 1024 * 1024;
  const label = opts.label || path.basename(String(file || "exe"));
  const started = Date.now();

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(file, args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      logWin32("error", { label, err: err && err.message ? err.message : err });
      reject(err);
      return;
    }

    const pid = child.pid;
    logWin32("spawn", { label, pid, timeoutMs });
    const chunks = [];
    let size = 0;
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      logWin32("timeout", { label, pid, ms: Date.now() - started, timeoutMs });
      try {
        child.kill();
      } catch (_) {
        // ignore
      }
      killProcessTree(pid);
    }, timeoutMs);

    child.stdout.on("data", (buf) => {
      size += buf.length;
      if (size <= maxBuffer) chunks.push(buf);
    });
    child.stderr.on("data", () => {});

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      logWin32("error", { label, pid, ms: Date.now() - started, err: err && err.message ? err.message : err });
      reject(err);
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const ms = Date.now() - started;
      if (timedOut) {
        logWin32("killed", { label, pid, ms, code, signal });
        const err = new Error(`${label} timed out after ${timeoutMs}ms`);
        err.killed = true;
        reject(err);
        return;
      }
      if (code !== 0) {
        logWin32("exit", { label, pid, ms, code });
        const err = new Error(`${label} exit ${code}`);
        err.code = code;
        reject(err);
        return;
      }
      logWin32("ok", { label, pid, ms, bytes: size });
      resolve(decodeChildOutput(Buffer.concat(chunks)));
    });
  });
}

module.exports = {
  systemRoot,
  windowsDebugEnabled,
  logWin32,
  decodeChildOutput,
  killProcessTree,
  execWindows,
};
