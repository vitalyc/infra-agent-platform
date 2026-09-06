/**
 * Process snapshot via tasklist.exe (CreateToolhelp32Snapshot), not WMI/WMIC.
 * WMIC is removed or pathologically slow on Windows Server 2025 / Win11 24H2.
 */
const { execWindows, systemRoot, logWin32 } = require("./win32Exec");

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (c === "," && !inQuotes) {
      out.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  out.push(cur);
  return out;
}

function parseTasklistMemBytes(value) {
  const n = Number(String(value || "").replace(/[^\d]/g, ""));
  if (!Number.isFinite(n) || n <= 0) return null;
  return n * 1024;
}

function parseTasklistCpuSeconds(value) {
  const m = String(value || "").trim().match(/^(\d+):(\d{2}):(\d{2})$/);
  if (!m) return NaN;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function headerIndex(headers, names) {
  const lower = headers.map((h) => String(h || "").trim().toLowerCase());
  for (const name of names) {
    const i = lower.indexOf(name.toLowerCase());
    if (i >= 0) return i;
  }
  return -1;
}

function parseTasklistCsv(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return [];
  const headers = parseCsvLine(lines[0]);
  const pidIdx = headerIndex(headers, ["PID"]);
  const nameIdx = headerIndex(headers, ["Image Name"]);
  const memIdx = headerIndex(headers, ["Mem Usage"]);
  const cpuIdx = headerIndex(headers, ["CPU Time"]);
  if (pidIdx < 0) return [];
  const rows = [];
  for (const line of lines.slice(1)) {
    const cols = parseCsvLine(line);
    const pid = Number(cols[pidIdx]);
    if (!Number.isFinite(pid) || pid <= 0) continue;
    rows.push({
      pid,
      name: nameIdx >= 0 ? String(cols[nameIdx] || "").trim() : "",
      memoryBytes: memIdx >= 0 ? parseTasklistMemBytes(cols[memIdx]) : null,
      cpuSeconds: cpuIdx >= 0 ? parseTasklistCpuSeconds(cols[cpuIdx]) : NaN,
    });
  }
  return rows;
}

async function readTasklistRows() {
  const exe = `${systemRoot()}\\System32\\tasklist.exe`;
  const started = Date.now();
  const stdout = await execWindows(exe, ["/FO", "CSV"], {
    timeoutMs: 5_000,
    maxBuffer: 4 * 1024 * 1024,
    label: "tasklist",
  });
  const rows = parseTasklistCsv(stdout);
  const ps = rows.filter((r) => /^powershell(\.exe)?$/i.test(r.name) || /^pwsh(\.exe)?$/i.test(r.name));
  maybeLogPowershellSnapshot(ps, rows.length, Date.now() - started);
  return rows;
}

let lastPsLog = { count: -1, at: 0 };
function maybeLogPowershellSnapshot(ps, rowCount, ms) {
  const now = Date.now();
  const changed = ps.length !== lastPsLog.count;
  if (!changed && now - lastPsLog.at < 60_000 && ps.length <= 1) return;
  lastPsLog = { count: ps.length, at: now };
  logWin32("snapshot", {
    label: "powershell-count",
    count: ps.length,
    pids: ps.map((p) => p.pid).join(",") || "-",
    tasklist_rows: rowCount,
    ms,
  });
}

module.exports = {
  parseCsvLine,
  parseTasklistCsv,
  parseTasklistMemBytes,
  parseTasklistCpuSeconds,
  readTasklistRows,
};
