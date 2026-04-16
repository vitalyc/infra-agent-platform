const http = require("http");
const https = require("https");
const os = require("os");
const { InMemoryInventoryStore } = require("./store");
const { LogUploader } = require("./logUploader");

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      // Hard cap to avoid memory blowup
      if (body.length > 2 * 1024 * 1024) {
        reject(new Error("payload_too_large"));
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  const payload = Buffer.from(JSON.stringify(obj), "utf8");
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", payload.length);
  res.end(payload);
}

function getBearerToken(req) {
  const auth = req.headers["authorization"];
  if (!auth) return null;
  const m = String(auth).match(/^Bearer\s+(.+)$/i);
  return m ? m[1] : null;
}

function requestJson(method, urlString, token, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlString);
    const lib = u.protocol === "https:" ? https : http;
    const payload = body ? Buffer.from(JSON.stringify(body), "utf8") : Buffer.from("", "utf8");
    const headers = {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": payload.length,
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const req = lib.request(
      {
        method,
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + (u.search || ""),
        headers,
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          const statusCode = res.statusCode || 0;
          let parsed = {};
          try {
            parsed = data ? JSON.parse(data) : {};
          } catch {
            parsed = { raw: data };
          }
          if (statusCode >= 200 && statusCode < 300) return resolve(parsed);
          const err = new Error(`http ${statusCode}`);
          err.statusCode = statusCode;
          err.body = parsed;
          reject(err);
        });
      },
    );

    req.on("error", reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error("timeout")));
    if (payload.length) req.write(payload);
    req.end();
  });
}

async function main() {
  const port = Number(process.env.AGENT_LOCAL_PORT || 42873);
  const host = process.env.AGENT_LOCAL_BIND || "127.0.0.1";

  const token = process.env.AGENT_LOCAL_TOKEN;
  if (!token) {
    // Agent should not start without local auth token.
    // In production, fail-fast to avoid accidentally exposing the endpoint.
    throw new Error("agent-service: AGENT_LOCAL_TOKEN env var is required");
  }

  const leaseSecondsDefault = Number(process.env.LEASE_SECONDS_DEFAULT || 120);
  const nextHeartbeatSecondsDefault = Number(process.env.NEXT_HEARTBEAT_SECONDS_DEFAULT || 30);

  const store = new InMemoryInventoryStore({
    leaseSecondsDefault,
    nextHeartbeatSecondsDefault,
  });

  const controlPlaneBaseUrl = (process.env.CONTROL_PLANE_BASE_URL || "").trim().replace(/\/+$/, "");
  const controlPlaneTimeoutMs = Number(process.env.CONTROL_PLANE_TIMEOUT_MS || 3000);
  const controlPlanePushMs = Number(process.env.CONTROL_PLANE_PUSH_MS || 5000);
  const agentId = process.env.AGENT_ID || os.hostname();
  const hostFacts = {
    hostname: os.hostname(),
    os: process.platform,
    arch: process.arch,
  };

  let controlToken = null;
  let lastPushStatus = { enabled: Boolean(controlPlaneBaseUrl), enrolled: false, last_error: null, last_push_at: null };

  const logBucket = (process.env.LOG_UPLOAD_S3_BUCKET || "").trim() || null;
  const logRegion = (process.env.LOG_UPLOAD_S3_REGION || process.env.AWS_REGION || "us-east-1").trim();
  const logPrefix = (process.env.LOG_UPLOAD_S3_PREFIX || "infra-agent-logs").replace(/^\/+|\/+$/g, "");
  const logIntervalMs = Number(process.env.LOG_UPLOAD_INTERVAL_MS || 60_000);
  const logMaxBytes = Number(process.env.LOG_UPLOAD_MAX_BYTES || 15 * 1024 * 1024);

  const logUploader = new LogUploader({
    store,
    agentId,
    bucket: logBucket,
    region: logRegion,
    prefix: logPrefix,
    intervalMs: logIntervalMs,
    maxUploadBytes: logMaxBytes,
  });
  let logUploadTimer = null;
  if (logUploader.enabled()) {
    logUploadTimer = setInterval(() => {
      logUploader.tick().catch(() => {});
    }, logIntervalMs);
    logUploader.tick().catch(() => {});
  }

  async function ensureEnrolled() {
    if (!controlPlaneBaseUrl) return;
    if (controlToken) return;
    const resp = await requestJson(
      "POST",
      `${controlPlaneBaseUrl}/api/v1/agents/enroll`,
      null,
      {
        agent_id: agentId,
        host_facts: hostFacts,
        public_key_fingerprint: null,
      },
      controlPlaneTimeoutMs,
    );
    controlToken = resp.control_token;
    lastPushStatus.enrolled = true;
  }

  async function pushInventoryTick() {
    if (!controlPlaneBaseUrl) return;
    try {
      await ensureEnrolled();
      const inventory = store.getInventorySnapshot(Date.now()).map((x) => ({
        service_type: x.service_type,
        instance_key: x.instance_key,
        version: x.version,
        pid: x.pid,
        tags: x.meta && x.meta.tags && typeof x.meta.tags === "object" ? x.meta.tags : {},
        install_root: x.meta && x.meta.install_root ? x.meta.install_root : null,
        config_roots: x.meta && Array.isArray(x.meta.config_roots) ? x.meta.config_roots : [],
        config_files: x.meta && Array.isArray(x.meta.config_files) ? x.meta.config_files : [],
        log_targets: x.meta && Array.isArray(x.meta.log_targets) ? x.meta.log_targets : [],
        last_started_at: x.meta && x.meta.started_at ? x.meta.started_at : null,
      }));

      await requestJson(
        "POST",
        `${controlPlaneBaseUrl}/api/v1/agents/${encodeURIComponent(agentId)}/heartbeat`,
        controlToken,
        {
          agent_id: agentId,
          host_status: { health: { status: "ok" }, uptime_seconds: Math.floor(process.uptime()) },
          service_instances: inventory,
        },
        controlPlaneTimeoutMs,
      );
      lastPushStatus.last_push_at = new Date().toISOString();
      lastPushStatus.last_error = null;
    } catch (e) {
      // token may be stale after server restart
      if (e && e.statusCode === 401) {
        controlToken = null;
        lastPushStatus.enrolled = false;
      }
      lastPushStatus.last_error = e && e.message ? e.message : String(e);
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method || "").toUpperCase();
      const pathname = (() => {
        try {
          const u = new URL(req.url, `http://${host}:${port}`);
          return u.pathname;
        } catch {
          return "";
        }
      })();

      // All local endpoints require auth; apply it before routing.
      const bearer = getBearerToken(req);
      if (!bearer || bearer !== token) {
        return sendJson(res, 401, { error: "unauthorized" });
      }

      // Debug endpoint
      if (method === "GET" && pathname === "/v1/debug/inventory") {
        const snapshot = store.getInventorySnapshot(Date.now());
        return sendJson(res, 200, { inventory: snapshot, server_time: new Date().toISOString() });
      }
      if (method === "GET" && pathname === "/v1/debug/control-plane") {
        return sendJson(res, 200, {
          agent_id: agentId,
          control_plane_base_url: controlPlaneBaseUrl || null,
          status: lastPushStatus,
        });
      }
      if (method === "GET" && pathname === "/v1/debug/log-upload") {
        return sendJson(res, 200, {
          enabled: logUploader.enabled(),
          bucket: logBucket,
          prefix: logPrefix,
          region: logRegion,
          interval_ms: logIntervalMs,
          max_upload_bytes: logMaxBytes,
          last_run: logUploader.lastRun,
          last_error: logUploader.lastError,
        });
      }

      // Only allow POST with JSON for the app endpoints.
      if (method !== "POST") {
        return sendJson(res, 404, { error: "not_found" });
      }
      const url = new URL(req.url, `http://${host}:${port}`);
      if (url.pathname === "/v1/app/register") {
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const result = store.register(payload);
        return sendJson(res, 200, result);
      }

      if (url.pathname === "/v1/app/heartbeat") {
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const result = store.heartbeat(payload);
        if (result && result.unknown) {
          return sendJson(res, 409, { error: "unknown_instance", message: "No active lease for this service instance" });
        }
        return sendJson(res, 200, result);
      }

      if (url.pathname === "/v1/app/unregister") {
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const result = store.unregister(payload);
        return sendJson(res, 200, result);
      }

      return sendJson(res, 404, { error: "not_found" });
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      if (msg === "payload_too_large") return sendJson(res, 413, { error: "payload_too_large" });
      if (msg === "invalid_request") return sendJson(res, 400, { error: "invalid_request" });
      return sendJson(res, 500, { error: "internal_error", message: msg });
    }
  });

  // Clean up periodically to avoid stale entries.
  const cleanupMs = Number(process.env.INVENTORY_CLEANUP_MS || 10 * 1000);
  const cleanupTimer = setInterval(() => store.cleanupExpired(Date.now()), cleanupMs);
  const pushTimer = setInterval(() => {
    pushInventoryTick().catch(() => {});
  }, controlPlanePushMs);
  // initial push attempt
  pushInventoryTick().catch(() => {});

  server.listen(port, host, () => {
    // eslint-disable-next-line no-console
    console.log(`agent-service listening on http://${host}:${port} (loopback only)`);
    // eslint-disable-next-line no-console
    console.log(`agent-service pid=${process.pid}`);
  });

  process.on("SIGINT", () => {
    clearInterval(cleanupTimer);
    clearInterval(pushTimer);
    if (logUploadTimer) clearInterval(logUploadTimer);
    server.close(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    clearInterval(cleanupTimer);
    clearInterval(pushTimer);
    if (logUploadTimer) clearInterval(logUploadTimer);
    server.close(() => process.exit(0));
  });
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e && e.message ? e.message : e);
  process.exit(1);
});

module.exports = { main };

