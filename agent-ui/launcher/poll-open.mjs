/**
 * Runs in the interactive user session (Startup / Scheduled Task / manual).
 * Polls agent-service for pending package-command approvals and opens a single
 * app-window (Edge or Chrome --app=...) so the operator sees a popup without
 * typing a URL.
 *
 * Re-opens the app window periodically while the same pending action(s) remain
 * **only after** the previous app-window process has exited (so closing with X
 * brings one window back — not a stack of new windows every N seconds).
 *
 * Env:
 *   INFRA_AGENT_SERVICE_URL  default http://127.0.0.1:42873
 *   INFRA_AGENT_UI_BEARER_TOKEN  same as agent-service AGENT_UI_BEARER_TOKEN (omit if unset on server)
 *   INFRA_AGENT_UI_POLL_MS   default 2000
 *   INFRA_AGENT_UI_QUICK_EXIT_MS  default 2500 — if the browser child exits sooner, assume hand-off to another process
 *   INFRA_AGENT_UI_QUICK_EXIT_COOLDOWN_MS  default 15000 — wait before spawning again after a quick exit (avoids window spam)
 *   INFRA_AGENT_UI_EXT_PID_PROBE_MS  default 5000 — min interval between Win32 command-line probes (same pending, window still open)
 *   INFRA_AGENT_UI_WINDOW_TITLE_MATCH  default infra-agent-ui — fallback when Edge omits the URL from child process command lines (MainWindowTitle match)
 *   INFRA_AGENT_UI_RAISE  default 1 — on Windows, restore + foreground (+ optional topmost) the UI window while actions are pending
 *   INFRA_AGENT_UI_TOPMOST  default 1 — keep the UI window HWND_TOPMOST while pending (set 0 to only refocus on an interval)
 *   While the operator has snoozed the queue (POST /v1/ui/postpone-queue), raise and topmost are disabled and TOPMOST is cleared so the browser can stay minimized or in the background.
 *   INFRA_AGENT_UI_REFOCUS_MS  default 8000 — min time between raise attempts when the window is already open (still requests attention)
 *   INFRA_AGENT_UI_RAISE_AFTER_SPAWN_MS  default 900 — delay before first raise after spawning Edge/Chrome (window title may not exist immediately)
 *
 * On Windows, Edge/Chrome often exit the spawned child while the real app window
 * keeps running in another process. The launcher then probes running msedge.exe /
 * chrome.exe command lines for this UI URL so we do not stack duplicate --app windows.
 *
 * If INFRA_AGENT_UI_BEARER_TOKEN is not set, tries to read AGENT_UI_BEARER_TOKEN from:
 *   agent-ui/.env then ../../agent-service/.env (repo layout).
 *
 * PowerShell: use $env:INFRA_AGENT_UI_BEARER_TOKEN = 'your-token' — CMD-style `set A=B` does not set process env for Node.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

const launcherDir = path.dirname(fileURLToPath(import.meta.url));

function readDotEnvKey(filePath, key) {
  try {
    if (!fs.existsSync(filePath)) return "";
    const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
    for (let line of lines) {
      const hash = line.indexOf("#");
      if (hash >= 0) line = line.slice(0, hash);
      line = line.trim();
      if (!line) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim();
      if (k !== key) continue;
      let v = line.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      return v;
    }
  } catch {
    return "";
  }
  return "";
}

function bootstrapBearerFromEnvFiles() {
  if (String(process.env.INFRA_AGENT_UI_BEARER_TOKEN || "").trim()) return;
  const agentUiEnv = path.join(launcherDir, "..", ".env");
  const repoRoot = path.resolve(launcherDir, "..", "..");
  const agentServiceEnv = path.join(repoRoot, "agent-service", ".env");
  for (const p of [agentUiEnv, agentServiceEnv]) {
    const t = readDotEnvKey(p, "AGENT_UI_BEARER_TOKEN") || readDotEnvKey(p, "INFRA_AGENT_UI_BEARER_TOKEN");
    if (t) {
      process.env.INFRA_AGENT_UI_BEARER_TOKEN = t;
      // eslint-disable-next-line no-console
      console.log("[agent-ui-launcher] using bearer from", p);
      return;
    }
  }
}

bootstrapBearerFromEnvFiles();

const base = (process.env.INFRA_AGENT_SERVICE_URL || "http://127.0.0.1:42873").replace(/\/+$/, "");
const token = String(process.env.INFRA_AGENT_UI_BEARER_TOKEN || "").trim();
const pollMs = Math.max(500, Number(process.env.INFRA_AGENT_UI_POLL_MS || 2000));
const uiPage = `${base}/v1/ui/`;
/** If the browser child exits within this many ms, treat as launcher-only exit; avoid respawn spam. */
const quickExitMs = Math.max(500, Number(process.env.INFRA_AGENT_UI_QUICK_EXIT_MS || 2500));
const quickExitCooldownMs = Math.max(3000, Number(process.env.INFRA_AGENT_UI_QUICK_EXIT_COOLDOWN_MS || 15_000));

/** @type {string} sorted action ids joined, or "" */
let lastPendingKey = "";

/** Last spawned browser for this pending key (avoid duplicate windows). */
let browserUi = { pid: null, forKey: "", child: null };

function isPidAlive(pid) {
  if (!pid || typeof pid !== "number") return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Substring expected in msedge.exe / chrome.exe --app=… command line for this UI. */
function commandLineNeedleForUi() {
  const u = new URL(uiPage);
  const path = u.pathname.replace(/\/+$/, "") || "/";
  const p = u.port || (u.protocol === "https:" ? "443" : "80");
  return `${u.hostname}:${p}${path}`.toLowerCase();
}

let extPidProbeCache = { at: 0, pid: null };
const extPidProbeTtlMs = Math.max(1500, Number(process.env.INFRA_AGENT_UI_EXT_PID_PROBE_MS || 5000));
const windowTitleMatch = String(process.env.INFRA_AGENT_UI_WINDOW_TITLE_MATCH || "infra-agent-ui").trim() || "infra-agent-ui";

const uiRaiseEnabled = !["0", "false", "no"].includes(String(process.env.INFRA_AGENT_UI_RAISE || "1").toLowerCase());
const uiTopmost = !["0", "false", "no"].includes(String(process.env.INFRA_AGENT_UI_TOPMOST || "1").toLowerCase());
const uiRefocusMs = Math.max(2000, Number(process.env.INFRA_AGENT_UI_REFOCUS_MS || 8000));
const uiRaiseAfterSpawnMs = Math.max(200, Number(process.env.INFRA_AGENT_UI_RAISE_AFTER_SPAWN_MS || 900));

let lastUiRaiseAt = 0;
/** True while GET /v1/ui/pending-actions reports queue_snoozed_until (operator chose postpone entire queue). */
let lastQueueSnoozeActive = false;

/** @returns {number | null} */
function findPidByCommandLineNeedle(needle) {
  for (const procName of ["msedge.exe", "chrome.exe"]) {
    const esc = procName.replace(/'/g, "''");
    const ps = [
      "$n = '" + needle + "'",
      "$p = Get-CimInstance Win32_Process -Filter \"Name='" + esc + "'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains($n) } | Select-Object -First 1 -ExpandProperty ProcessId",
      "if ($p) { [Console]::Out.Write([string]$p) }",
    ].join("; ");
    try {
      const out = execFileSync(powershellExe(), ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 12_000,
        maxBuffer: 256 * 1024,
      }).trim();
      const pid = parseInt(out, 10);
      if (Number.isFinite(pid) && pid > 0) return pid;
    } catch {
      /* ignore */
    }
  }
  return null;
}

function powershellExe() {
  return process.env.SystemRoot
    ? `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
    : "powershell.exe";
}

function buildRaiseWindowPowershell({ topmost, releaseOnly }) {
  const needleLiteral = windowTitleMatch.replace(/'/g, "''");
  const wantTop = topmost ? 1 : 0;
  const rel = releaseOnly ? 1 : 0;
  return [
    "Add-Type @\"",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public class AgentUiWin {",
    "  [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr hWnd);",
    "  [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);",
    "  [DllImport(\"user32.dll\")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);",
    "  public static readonly IntPtr TOPMOST = new IntPtr(-1);",
    "  public static readonly IntPtr NOTOPMOST = new IntPtr(-2);",
    "  public const uint SWP_NOMOVE = 0x0002;",
    "  public const uint SWP_NOSIZE = 0x0001;",
    "  public const uint SWP_SHOWWINDOW = 0x0040;",
    "  public const int SW_RESTORE = 9;",
    "}",
    "\"@",
    `$needle = '${needleLiteral}'`,
    `$wantTop = ${wantTop}`,
    `$releaseOnly = ${rel}`,
    "$p = Get-Process msedge,chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -and ($_.MainWindowTitle.ToLower().Contains($needle.ToLower())) } | Select-Object -First 1",
    "if ($null -eq $p -or $p.MainWindowHandle -eq [IntPtr]::Zero) { exit 0 }",
    "$h = $p.MainWindowHandle",
    "$flags = [AgentUiWin]::SWP_NOMOVE -bor [AgentUiWin]::SWP_NOSIZE -bor [AgentUiWin]::SWP_SHOWWINDOW",
    "if ($releaseOnly -eq 1) {",
    "  [void][AgentUiWin]::SetWindowPos($h, [AgentUiWin]::NOTOPMOST, 0, 0, 0, 0, $flags)",
    "  exit 0",
    "}",
    "[void][AgentUiWin]::ShowWindow($h, [AgentUiWin]::SW_RESTORE)",
    "if ($wantTop -eq 1) {",
    "  [void][AgentUiWin]::SetWindowPos($h, [AgentUiWin]::TOPMOST, 0, 0, 0, 0, $flags)",
    "} else {",
    "  [void][AgentUiWin]::SetWindowPos($h, [AgentUiWin]::NOTOPMOST, 0, 0, 0, 0, $flags)",
    "}",
    "[void][AgentUiWin]::SetForegroundWindow($h)",
    "exit 0",
  ].join("\r\n");
}

function execPowershellEncoded(scriptBody) {
  if (process.platform !== "win32" || !scriptBody) return;
  const b64 = Buffer.from(scriptBody, "utf16le").toString("base64");
  execFile(
    powershellExe(),
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-EncodedCommand", b64],
    { windowsHide: true, timeout: 20_000 },
    () => {},
  );
}

/** Restore + foreground (+ optional TOPMOST) the agent UI browser window (match INFRA_AGENT_UI_WINDOW_TITLE_MATCH). */
function maybeRequestUiAttention(opts) {
  if (!uiRaiseEnabled || process.platform !== "win32") return;
  if (lastQueueSnoozeActive) return;
  const force = Boolean(opts && opts.force);
  const now = Date.now();
  if (!force && now - lastUiRaiseAt < uiRefocusMs) return;
  lastUiRaiseAt = now;
  execPowershellEncoded(buildRaiseWindowPowershell({ topmost: uiTopmost, releaseOnly: false }));
}

function releaseAgentUiTopmost() {
  if (process.platform !== "win32") return;
  execPowershellEncoded(buildRaiseWindowPowershell({ topmost: false, releaseOnly: true }));
}

/** Edge often omits --app URL from utility processes; match visible window title. */
function findPidByWindowTitleMatch() {
  const sub = windowTitleMatch.replace(/'/g, "''");
  const ps = [
    "$sub = '" + sub + "'",
    "$p = Get-Process msedge,chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.ToLower().Contains($sub.ToLower()) } | Select-Object -First 1 -ExpandProperty Id",
    "if ($p) { [Console]::Out.Write([string]$p) }",
  ].join("; ");
  try {
    const out = execFileSync(powershellExe(), ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 8000,
      maxBuffer: 256 * 1024,
    }).trim();
    const pid = parseInt(out, 10);
    if (Number.isFinite(pid) && pid > 0) return pid;
  } catch {
    /* ignore */
  }
  return null;
}

/** @returns {number | null} */
function findBrowserPidHostingOurUi() {
  if (process.platform !== "win32") return null;
  const now = Date.now();
  if (now - extPidProbeCache.at < extPidProbeTtlMs && extPidProbeCache.pid && isPidAlive(extPidProbeCache.pid)) {
    return extPidProbeCache.pid;
  }
  const needle = commandLineNeedleForUi().replace(/'/g, "''");
  let found = findPidByCommandLineNeedle(needle);
  if (!found) found = findPidByWindowTitleMatch();
  extPidProbeCache = { at: now, pid: found };
  return found;
}

function shouldSkipOpenBecauseUiAlreadyVisible(key) {
  if (!key) return true;

  if (browserUi.forKey === key && browserUi.pid && isPidAlive(browserUi.pid)) return true;

  const ext = findBrowserPidHostingOurUi();
  if (ext && isPidAlive(ext)) {
    browserUi = { pid: ext, forKey: key, child: null };
    return true;
  }

  if (browserUi.pid && !isPidAlive(browserUi.pid)) {
    browserUi = { pid: null, forKey: "", child: null };
  }
  return false;
}

let lastSkipDuplicateLog = 0;
function logSkipDuplicate() {
  const t = Date.now();
  if (t - lastSkipDuplicateLog > 45_000) {
    lastSkipDuplicateLog = t;
    const pid = browserUi.pid;
    const pidPart = pid != null && typeof pid === "number" ? `trackedPid=${pid}` : "trackedPid=(none)";
    const source = browserUi.child ? "source=spawned-child" : "source=probed-window-or-cmdline";
    const alive = pid != null && typeof pid === "number" ? `process.kill(pid,0)=${isPidAlive(pid)}` : "";
    // eslint-disable-next-line no-console
    console.log(
      "[agent-ui-launcher] same pending actions; app window still running — skip duplicate open (" +
        [pidPart, source, alive].filter(Boolean).join(", ") +
        ")",
    );
  }
}

/** Last spawn: if child exited very quickly, back off (Edge may hand off to another process). */
let spawnBackoffUntil = 0;

function pendingKey(actions) {
  return (actions || [])
    .map((a) => a && a.id)
    .filter(Boolean)
    .sort()
    .join("|");
}

/** Pending launcher key: stable while any job awaits approval (including global queue snooze when actions[] is empty). */
function pendingKeyFromApiResponse(data) {
  const fp = data && typeof data.awaiting_fingerprint === "string" ? data.awaiting_fingerprint.trim() : "";
  if (fp) return fp;
  const actions = Array.isArray(data && data.actions) ? data.actions : [];
  return pendingKey(actions);
}

function findBrowser() {
  const edge = [
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ].find((p) => fs.existsSync(p));
  if (edge) return { exe: edge, kind: "edge" };
  const chrome = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ].find((p) => fs.existsSync(p));
  if (chrome) return { exe: chrome, kind: "chrome" };
  return null;
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const lib = u.protocol === "https:" ? https : http;
    const headers = { Accept: "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    const req = lib.request(
      { method: "GET", hostname: u.hostname, port, path: u.pathname + u.search, headers },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          body += c;
        });
        res.on("end", () => {
          if (res.statusCode && res.statusCode >= 400) {
            const err = new Error(`HTTP ${res.statusCode}`);
            err.body = body;
            return reject(err);
          }
          try {
            resolve(body ? JSON.parse(body) : {});
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(8000, () => req.destroy(new Error("timeout")));
    req.end();
  });
}

let lastErrorLog = 0;
function logErr(msg) {
  const now = Date.now();
  if (now - lastErrorLog > 30_000) {
    lastErrorLog = now;
    console.error("[agent-ui-launcher]", msg);
  }
}

function openAppWindowForKey(key) {
  if (!key) return false;
  if (Date.now() < spawnBackoffUntil) return false;
  if (shouldSkipOpenBecauseUiAlreadyVisible(key)) {
    logSkipDuplicate();
    return false;
  }

  const br = findBrowser();
  if (br) {
    const args = [`--app=${uiPage}`, "--new-window"];
    const child = spawn(br.exe, args, { detached: true, stdio: "ignore" });
    child.unref();
    const spawnAt = Date.now();
    browserUi = { pid: child.pid, forKey: key, child };
    child.on("exit", () => {
      const quick = Date.now() - spawnAt < quickExitMs;
      if (browserUi.child === child) {
        browserUi = { pid: null, forKey: "", child: null };
        if (quick) spawnBackoffUntil = Date.now() + quickExitCooldownMs;
      }
    });
    console.log(`[agent-ui-launcher] opened ${br.kind} app window pid=${child.pid} -> ${uiPage}`);
    setTimeout(() => {
      if (!lastQueueSnoozeActive) maybeRequestUiAttention({ force: true });
    }, uiRaiseAfterSpawnMs);
    return true;
  }
  spawn("cmd", ["/c", "start", "", uiPage], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  browserUi = { pid: null, forKey: key, child: null };
  console.warn("[agent-ui-launcher] Edge/Chrome not found; opened default browser for", uiPage);
  return true;
}

async function tick() {
  try {
    const data = await fetchJson(`${base}/v1/ui/pending-actions`);
    const key = pendingKeyFromApiResponse(data);
    const queueSnoozeActive = Boolean(data.queue_snoozed_until);

    if (!key) {
      lastPendingKey = "";
      lastQueueSnoozeActive = false;
      spawnBackoffUntil = 0;
      extPidProbeCache = { at: 0, pid: null };
      browserUi = { pid: null, forKey: "", child: null };
      lastUiRaiseAt = 0;
      releaseAgentUiTopmost();
      return;
    }

    if (queueSnoozeActive) {
      if (!lastQueueSnoozeActive) releaseAgentUiTopmost();
      lastQueueSnoozeActive = true;
      lastPendingKey = key;
      return;
    }

    if (lastQueueSnoozeActive) {
      lastQueueSnoozeActive = false;
      maybeRequestUiAttention({ force: true });
    }

    if (key !== lastPendingKey) {
      lastPendingKey = key;
      spawnBackoffUntil = 0;
      lastUiRaiseAt = 0;
      const opened = openAppWindowForKey(key);
      if (!opened) maybeRequestUiAttention({ force: true });
      return;
    }

    // Same pending set: open again only when no Edge/Chrome --app= window is already running for this URL
    // (tracked child PID is unreliable on Windows because the launcher process often exits early).
    openAppWindowForKey(key);
    maybeRequestUiAttention({});
  } catch (e) {
    let msg = e && e.message ? e.message : String(e);
    if (String(msg).includes("403")) {
      msg +=
        " — bearer missing or wrong vs agent-service AGENT_UI_BEARER_TOKEN. In PowerShell use: $env:INFRA_AGENT_UI_BEARER_TOKEN='…'; npm run launcher" +
        (e && e.body ? " body=" + String(e.body).slice(0, 200) : "");
    }
    logErr(msg);
  }
}

// eslint-disable-next-line no-console
console.log("[agent-ui-launcher] polling", `${base}/v1/ui/pending-actions`, "every", pollMs, "ms");
// eslint-disable-next-line no-console
console.log("[agent-ui-launcher] skip duplicate opens while an Edge/Chrome --app= process still references this UI URL (Win32 process probe)");
if (process.platform === "win32") {
  // eslint-disable-next-line no-console
  console.log(
    "[agent-ui-launcher] Windows UI attention:",
    `raise=${uiRaiseEnabled ? "on" : "off"}`,
    `topmost=${uiTopmost ? "on" : "off"}`,
    `refocus>=${uiRefocusMs}ms`,
    `afterSpawn=${uiRaiseAfterSpawnMs}ms`,
    "queue_snooze=disables raise/topmost",
  );
}
// eslint-disable-next-line no-console
console.log(
  "[agent-ui-launcher] bearer:",
  token ? `${token.slice(0, 4)}…${token.slice(-4)} (${token.length} chars)` : "(none — OK only if AGENT_UI_BEARER_TOKEN unset on agent-service)",
);
setInterval(() => {
  tick().catch(() => {});
}, pollMs);
tick().catch(() => {});
