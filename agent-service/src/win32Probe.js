/**
 * Windows host probes that must not spawn PowerShell or WMI on the heartbeat path.
 * Injecto registry is read via reg.exe (HKU enumeration), not Get-CimInstance.
 * Child processes are killed as a tree on timeout (see win32Exec.js).
 */
const { execWindows, systemRoot, logWin32, decodeChildOutput } = require("./win32Exec");

const DEFAULT_MIN_INTERVAL_MS = 5 * 60 * 1000;

function probeMinIntervalMs() {
  const raw = process.env.WINDOWS_PROBE_MIN_INTERVAL_MS;
  if (raw == null || String(raw).trim() === "") return DEFAULT_MIN_INTERVAL_MS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_MIN_INTERVAL_MS;
  return n;
}

function parseWmicList(text) {
  const records = [];
  let current = {};
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.replace(/\0/g, "").trim();
    if (!line) {
      if (Object.keys(current).length) {
        records.push(current);
        current = {};
      }
      continue;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    current[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  if (Object.keys(current).length) records.push(current);
  return records;
}

function parseHkuSids(text) {
  const sids = [];
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    const m = line.match(/^HKEY_USERS\\(S-1-5-21-\d+(-\d+)+)$/i);
    if (m) sids.push(m[1]);
  }
  return sids;
}

async function listWindowsDriveRoots() {
  const fsutil = `${systemRoot()}\\System32\\fsutil.exe`;
  try {
    const text = await execWindows(fsutil, ["fsinfo", "drives"], {
      timeoutMs: 3_000,
      maxBuffer: 4096,
      label: "fsutil-drives",
    });
    const matches = String(text).match(/[A-Z]:\\/gi) || [];
    const unique = [...new Set(matches.map((m) => m.toUpperCase()))];
    if (unique.length) return unique;
  } catch (_) {
    // fall through
  }
  const sys = String(process.env.SystemDrive || "C:").replace(/\\/g, "");
  return [`${sys}\\`];
}

function parseRegQuery(text) {
  const out = {};
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("HKEY_") || line.startsWith("ERROR:")) continue;
    const match = line.match(/^(\S+)\s+REG_(\S+)\s+(.*)$/);
    if (!match) continue;
    const name = match[1];
    const type = match[2];
    let value = match[3];
    if (type === "DWORD" || type === "QWORD") {
      const n = Number.parseInt(String(value).replace(/^0x/i, ""), 16);
      out[name] = Number.isFinite(n) ? n : value;
    } else {
      out[name] = value;
    }
  }
  return out;
}

async function queryRegistry(regPath, timeoutMs = 8_000) {
  const reg = `${systemRoot()}\\System32\\reg.exe`;
  try {
    const text = await execWindows(reg, ["query", regPath], {
      timeoutMs,
      maxBuffer: 1024 * 1024,
      label: `reg-query`,
    });
    return parseRegQuery(text);
  } catch (_) {
    return {};
  }
}

async function listInteractiveHkuSids() {
  const reg = `${systemRoot()}\\System32\\reg.exe`;
  try {
    const text = await execWindows(reg, ["query", "HKU"], {
      timeoutMs: 5_000,
      maxBuffer: 256 * 1024,
      label: "reg-query-hku",
    });
    return parseHkuSids(text);
  } catch (e) {
    logWin32("error", { label: "reg-query-hku", err: e && e.message ? e.message : e });
    return [];
  }
}

async function collectNvidiaGpusNative() {
  const candidates = [
    "nvidia-smi.exe",
    `${systemRoot()}\\System32\\nvidia-smi.exe`,
    "C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe",
  ];
  let lastErr = null;
  for (const file of candidates) {
    try {
      const text = await execWindows(
        file,
        ["--query-gpu=name,driver_version", "--format=csv,noheader"],
        { timeoutMs: 8_000, maxBuffer: 256 * 1024, label: "nvidia-smi" },
      );
      return String(text || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const parts = line.split(",").map((p) => p.trim());
          if (parts.length >= 2) return `${parts[0]} ${parts.slice(1).join(" ")}`.trim();
          return line;
        });
    } catch (e) {
      lastErr = e;
    }
  }
  const err = lastErr || new Error("nvidia-smi_unavailable");
  err.code = "nvidia_smi_unavailable";
  throw err;
}

async function collectNvidiaGpus(errors) {
  try {
    return await collectNvidiaGpusNative();
  } catch (e) {
    if (errors) {
      errors.push({
        code: "nvidia_smi",
        detail: e && e.message ? e.message : String(e),
      });
    }
    return [];
  }
}

function wmiDateTimeToIso(value) {
  const m = String(value || "").match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
  if (!m) return null;
  const tz = String(value).match(/([+-]\d{3,4})$/);
  const date = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
  if (tz) {
    const raw = tz[1];
    const sign = raw.startsWith("-") ? -1 : 1;
    const digits = raw.replace(/[+-]/, "");
    const minutes = digits.length <= 3 ? Number(digits) : Number(digits.slice(0, -2)) * 60 + Number(digits.slice(-2));
    if (Number.isFinite(minutes)) date.setUTCMinutes(date.getUTCMinutes() - sign * minutes);
  }
  return date.toISOString();
}

module.exports = {
  DEFAULT_MIN_INTERVAL_MS,
  probeMinIntervalMs,
  execWindows,
  listWindowsDriveRoots,
  listInteractiveHkuSids,
  parseHkuSids,
  parseWmicList,
  parseRegQuery,
  queryRegistry,
  collectNvidiaGpus,
  wmiDateTimeToIso,
  decodeChildOutput,
};
