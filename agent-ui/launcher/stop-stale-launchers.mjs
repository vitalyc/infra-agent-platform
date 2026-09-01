/**
 * One-shot at logon: stop leftover poll-open / session-tasks Node processes.
 * Uses pid files first, then a timed WMIC listing (not in-process CIM — that
 * hung start-hidden.ps1 and left extra powershell.exe after login).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import { launcherPidFilePath } from "./pid-file.mjs";

const needles = ["poll-open.mjs", "session-tasks.mjs"];

function killPid(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return;
  try {
    process.kill(n, "SIGTERM");
  } catch {
    /* already gone */
  }
  try {
    const child = spawn(
      `${process.env.SystemRoot || "C:\\Windows"}\\System32\\taskkill.exe`,
      ["/T", "/F", "/PID", String(n)],
      { windowsHide: true, stdio: "ignore" },
    );
    child.unref();
  } catch {
    /* ignore */
  }
}

function killPidFiles() {
  for (const name of ["poll-open.pid", "session-tasks.pid"]) {
    const file = launcherPidFilePath(name);
    try {
      const raw = fs.readFileSync(file, "utf8").trim();
      killPid(raw);
      fs.unlinkSync(file);
    } catch {
      /* missing or unreadable */
    }
  }
}

function run(file, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      resolve("");
      return;
    }
    let out = "";
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      try {
        spawn(
          `${process.env.SystemRoot || "C:\\Windows"}\\System32\\taskkill.exe`,
          ["/T", "/F", "/PID", String(child.pid)],
          { windowsHide: true, stdio: "ignore" },
        ).unref();
      } catch {
        /* ignore */
      }
      resolve(out);
    }, timeoutMs);
    child.stdout.on("data", (buf) => {
      out += buf.toString("utf8");
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve("");
    });
    child.on("close", () => {
      clearTimeout(timer);
      resolve(out);
    });
  });
}

function pidsFromWmicList(text) {
  const pids = [];
  const blocks = String(text || "").split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const cmd = /CommandLine=(.*)/i.exec(block);
    const pid = /ProcessId=(\d+)/i.exec(block);
    if (!cmd || !pid) continue;
    const line = String(cmd[1] || "");
    if (!needles.some((n) => line.toLowerCase().includes(n.toLowerCase()))) continue;
    pids.push(pid[1]);
  }
  return pids;
}

killPidFiles();

if (process.platform === "win32") {
  const wmic = `${process.env.SystemRoot || "C:\\Windows"}\\System32\\wbem\\wmic.exe`;
  if (fs.existsSync(wmic)) {
    const out = await run(wmic, ["process", "where", "name='node.exe'", "get", "ProcessId,CommandLine", "/FORMAT:LIST"], 2500);
    for (const pid of pidsFromWmicList(out)) killPid(pid);
  }
}
