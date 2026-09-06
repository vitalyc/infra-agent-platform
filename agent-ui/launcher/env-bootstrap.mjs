/**
 * Resolve agent-ui launcher settings from process env and shared .env files.
 * Supports repo dev layout and Windows install layout (C:\infra-agent\shared\.env).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const launcherDir = path.dirname(fileURLToPath(import.meta.url));

export function readDotEnvKey(filePath, key) {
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

/** @returns {string[]} */
export function sharedEnvFileCandidates() {
  const installRoot = path.resolve(launcherDir, "..", "..", "..");
  const currentRoot = path.resolve(launcherDir, "..", "..");
  const out = [];
  const explicit = String(process.env.INFRA_AGENT_ENV_FILE || "").trim();
  if (explicit) out.push(explicit);
  out.push(
    path.join(installRoot, "shared", ".env"),
    "C:\\infra-agent\\shared\\.env",
    path.join(currentRoot, "agent-service", ".env"),
    path.join(launcherDir, "..", ".env"),
  );
  return [...new Set(out.map((p) => path.resolve(p)))];
}

export function bootstrapLauncherEnv() {
  for (const envFile of sharedEnvFileCandidates()) {
    if (!String(process.env.INFRA_AGENT_UI_BEARER_TOKEN || "").trim()) {
      const bearer =
        readDotEnvKey(envFile, "AGENT_UI_BEARER_TOKEN") ||
        readDotEnvKey(envFile, "INFRA_AGENT_UI_BEARER_TOKEN");
      if (bearer) {
        process.env.INFRA_AGENT_UI_BEARER_TOKEN = bearer;
        // eslint-disable-next-line no-console
        console.log("[agent-ui-launcher] using bearer from", envFile);
      }
    }

    if (!String(process.env.INFRA_AGENT_SERVICE_URL || "").trim()) {
      const bind = readDotEnvKey(envFile, "AGENT_LOCAL_BIND") || "127.0.0.1";
      const port = readDotEnvKey(envFile, "AGENT_LOCAL_PORT") || "42873";
      if (readDotEnvKey(envFile, "AGENT_LOCAL_PORT") || readDotEnvKey(envFile, "AGENT_LOCAL_BIND")) {
        process.env.INFRA_AGENT_SERVICE_URL = `http://${bind}:${port}`;
        // eslint-disable-next-line no-console
        console.log("[agent-ui-launcher] using service URL from", envFile);
      }
    }
  }

  if (!String(process.env.INFRA_AGENT_SERVICE_URL || "").trim()) {
    process.env.INFRA_AGENT_SERVICE_URL = "http://127.0.0.1:42873";
  }
}
