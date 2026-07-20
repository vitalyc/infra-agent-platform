/**
 * User-session helper: applies HKCU registry_set tasks queued by agent-service (SYSTEM).
 * Run alongside the approve launcher (same interactive session).
 *
 * Env:
 *   INFRA_AGENT_SERVICE_URL  default http://127.0.0.1:42873
 *   INFRA_AGENT_UI_BEARER_TOKEN  same as agent-service AGENT_UI_BEARER_TOKEN
 *   INFRA_AGENT_SESSION_POLL_MS  default 2000
 */
import { execFileSync } from "node:child_process";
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

function bootstrapBearer() {
  if (String(process.env.INFRA_AGENT_UI_BEARER_TOKEN || "").trim()) return;
  const agentUiEnv = path.join(launcherDir, "..", ".env");
  const repoRoot = path.resolve(launcherDir, "..", "..");
  const agentServiceEnv = path.join(repoRoot, "agent-service", ".env");
  for (const p of [agentUiEnv, agentServiceEnv]) {
    const t = readDotEnvKey(p, "AGENT_UI_BEARER_TOKEN") || readDotEnvKey(p, "INFRA_AGENT_UI_BEARER_TOKEN");
    if (t) {
      process.env.INFRA_AGENT_UI_BEARER_TOKEN = t;
      return;
    }
  }
}

function requestJson(method, urlString, bearer, body) {
  const u = new URL(urlString);
  const lib = u.protocol === "https:" ? https : http;
  const headers = { Accept: "application/json" };
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  let payload = null;
  if (body != null) {
    payload = Buffer.from(JSON.stringify(body), "utf8");
    headers["Content-Type"] = "application/json; charset=utf-8";
    headers["Content-Length"] = String(payload.length);
  }
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        method,
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        headers,
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          data += c;
        });
        res.on("end", () => {
          let parsed = {};
          try {
            parsed = data ? JSON.parse(data) : {};
          } catch {
            parsed = { raw: data };
          }
          if ((res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300) resolve(parsed);
          else reject(new Error(parsed.error || `http_${res.statusCode}`));
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function hivePath(hive) {
  const h = String(hive || "hkcu_injecto");
  if (h === "hkcu_injecto_bf" || h === "medialooks_bf") {
    return "HKCU:\\Software\\Medialooks\\MFormats\\MFRenderer\\BF";
  }
  return "HKCU:\\Software\\Injecto";
}

function applyRegistrySet(task) {
  const values = task.values && typeof task.values === "object" ? task.values : {};
  const hive = String(task.hive || "hkcu_injecto");
  const applied = {};
  const injectoKeys = new Set(["UseBFFifo", "BFOutputBuffers", "MLInputBuffers2", "EnableAIKeying", "Preset", "PresetType"]);
  const medialooksKeys = new Set(["renderer_mode", "input.buffers", "output.buffers"]);

  for (const [name, raw] of Object.entries(values)) {
    let regPath = hivePath(hive);
    if (hive === "hkcu_injecto_bf") {
      if (injectoKeys.has(name)) regPath = "HKCU:\\Software\\Injecto";
      else if (medialooksKeys.has(name)) regPath = "HKCU:\\Software\\Medialooks\\MFormats\\MFRenderer\\BF";
    }
    const safeName = String(name).replace(/'/g, "''");
    const safePath = String(regPath).replace(/'/g, "''");
    let type = "String";
    let valueExpr;
    if (typeof raw === "number" && Number.isInteger(raw)) {
      type = "DWord";
      valueExpr = String(raw);
    } else if (typeof raw === "boolean") {
      type = "DWord";
      valueExpr = raw ? "1" : "0";
    } else {
      valueExpr = `'${String(raw).replace(/'/g, "''")}'`;
    }
    const script = `
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath '${safePath}')) {
  New-Item -Path '${safePath}' -Force | Out-Null
}
New-ItemProperty -LiteralPath '${safePath}' -Name '${safeName}' -Value ${valueExpr} -PropertyType ${type} -Force | Out-Null
`.trim();
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    applied[name] = raw;
  }
  return applied;
}

async function tick(baseUrl, bearer) {
  const list = await requestJson("GET", `${baseUrl}/v1/ui/session-tasks`, bearer, null);
  const tasks = Array.isArray(list.tasks) ? list.tasks : [];
  for (const task of tasks) {
    const taskId = task.task_id;
    if (!taskId) continue;
    try {
      if (String(task.kind || "") !== "registry_set") {
        await requestJson("POST", `${baseUrl}/v1/ui/session-tasks/${encodeURIComponent(taskId)}/complete`, bearer, {
          ok: false,
          error: "unsupported_kind",
        });
        continue;
      }
      const applied = applyRegistrySet(task);
      // eslint-disable-next-line no-console
      console.log(`[session-tasks] applied ${taskId} hive=${task.hive} keys=${Object.keys(applied).join(",")}`);
      await requestJson("POST", `${baseUrl}/v1/ui/session-tasks/${encodeURIComponent(taskId)}/complete`, bearer, {
        ok: true,
        applied,
      });
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      // eslint-disable-next-line no-console
      console.error(`[session-tasks] failed ${taskId}:`, msg);
      try {
        await requestJson("POST", `${baseUrl}/v1/ui/session-tasks/${encodeURIComponent(taskId)}/complete`, bearer, {
          ok: false,
          error: msg,
        });
      } catch (_) {
        /* ignore */
      }
    }
  }
}

async function main() {
  bootstrapBearer();
  const baseUrl = String(process.env.INFRA_AGENT_SERVICE_URL || "http://127.0.0.1:42873").replace(/\/+$/, "");
  const bearer = String(process.env.INFRA_AGENT_UI_BEARER_TOKEN || "").trim();
  const pollMs = Math.max(500, Number(process.env.INFRA_AGENT_SESSION_POLL_MS || 2000));
  // eslint-disable-next-line no-console
  console.log(`[session-tasks] polling ${baseUrl}/v1/ui/session-tasks every ${pollMs}ms`);
  for (;;) {
    try {
      await tick(baseUrl, bearer || null);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[session-tasks]", e && e.message ? e.message : e);
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});
