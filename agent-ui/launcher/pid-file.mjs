/**
 * Record this launcher PID so start-hidden.ps1 can stop a leftover copy
 * without WMI/CIM (those hang on Server 2025 and leave powershell.exe behind).
 */
import fs from "node:fs";
import path from "node:path";

export function launcherPidFilePath(basename) {
  const explicit = String(process.env.INFRA_AGENT_UI_LOG_FILE || "").trim();
  const dir = explicit
    ? path.dirname(explicit)
    : process.env.INFRA_AGENT_UI_LOG_DIR || "C:\\infra-agent\\shared\\logs";
  return path.join(dir, basename);
}

export function bindLauncherPidFile(basename) {
  if (process.platform !== "win32") return;
  const file = launcherPidFilePath(basename);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, String(process.pid), "utf8");
  } catch {
    return;
  }
  const clear = () => {
    try {
      fs.unlinkSync(file);
    } catch {
      /* ignore */
    }
  };
  process.on("exit", clear);
  process.on("SIGINT", () => {
    clear();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    clear();
    process.exit(0);
  });
}
