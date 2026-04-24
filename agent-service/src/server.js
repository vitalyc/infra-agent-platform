const http = require("http");
const https = require("https");
const os = require("os");
const { InMemoryInventoryStore } = require("./store");
const { LogUploader } = require("./logUploader");
const config = require("./config");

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
  const port = config.AGENT_LOCAL_PORT;
  const host = config.AGENT_LOCAL_BIND;

  const token = config.AGENT_LOCAL_TOKEN;
  if (!token) {
    // Agent should not start without local auth token.
    // In production, fail-fast to avoid accidentally exposing the endpoint.
    throw new Error("agent-service: AGENT_LOCAL_TOKEN env var is required");
  }

  const leaseSecondsDefault = config.LEASE_SECONDS_DEFAULT;
  const nextHeartbeatSecondsDefault = config.NEXT_HEARTBEAT_SECONDS_DEFAULT;

  const store = new InMemoryInventoryStore({
    leaseSecondsDefault,
    nextHeartbeatSecondsDefault,
  });

  const controlPlaneBaseUrl = String(config.CONTROL_PLANE_BASE_URL || "").trim().replace(/\/+$/, "");
  const controlPlaneTimeoutMs = config.CONTROL_PLANE_TIMEOUT_MS;
  const controlPlanePushMs = config.CONTROL_PLANE_PUSH_MS;
  const agentId = config.AGENT_ID || os.hostname();
  const hostFacts = {
    hostname: os.hostname(),
    os: process.platform,
    arch: process.arch,
  };

  let controlToken = null;
  let lastPushStatus = { enabled: Boolean(controlPlaneBaseUrl), enrolled: false, last_error: null, last_push_at: null };

  const logBucketRaw = config.LOG_UPLOAD_S3_BUCKET;
  const logBucket = (logBucketRaw || "").trim() || null;
  const logRegion = (config.LOG_UPLOAD_S3_REGION || config.AWS_REGION || "us-east-1").trim();
  const logPrefix = config.LOG_UPLOAD_S3_PREFIX.replace(/^\/+|\/+$/g, "");
  const logIntervalMs = config.LOG_UPLOAD_INTERVAL_MS;
  const logMaxBytes = config.LOG_UPLOAD_MAX_BYTES;
  const logVerbose = config.LOG_UPLOAD_VERBOSE;

  if (!logBucket && String(config.CONTROL_PLANE_LOGS_S3_BUCKET || "").trim()) {
    // eslint-disable-next-line no-console
    console.warn(
      "[log-upload] LOG_UPLOAD_S3_BUCKET is not set, but CONTROL_PLANE_LOGS_S3_BUCKET is. " +
        "The agent reads only LOG_UPLOAD_* (same bucket/prefix as control-plane). Set LOG_UPLOAD_S3_BUCKET.",
    );
  }
  // eslint-disable-next-line no-console
  console.log(
    `[log-upload] configured: bucket=${logBucket || "(none — uploads disabled)"} region=${logRegion} prefix=${logPrefix} interval_ms=${logIntervalMs} max_bytes=${logMaxBytes} verbose=${logVerbose}`,
  );

  const logUploader = new LogUploader({
    store,
    agentId,
    bucket: logBucket,
    region: logRegion,
    prefix: logPrefix,
    intervalMs: logIntervalMs,
    maxUploadBytes: logMaxBytes,
    verbose: logVerbose,
  });
  let logUploadTimer = null;
  if (logUploader.enabled()) {
    // eslint-disable-next-line no-console
    console.log(`[log-upload] started: first tick now, then every ${logIntervalMs}ms`);
    logUploadTimer = setInterval(() => {
      logUploader.tick().catch((err) => {
        // eslint-disable-next-line no-console
        console.error("[log-upload] tick failed:", err && err.message ? err.message : err);
      });
    }, logIntervalMs);
    logUploader.tick().catch((err) => {
      // eslint-disable-next-line no-console
      console.error("[log-upload] initial tick failed:", err && err.message ? err.message : err);
    });
  } else {
    // eslint-disable-next-line no-console
    console.warn("[log-upload] disabled (set LOG_UPLOAD_S3_BUCKET to enable S3 uploads)");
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

      if (method === "GET" && pathname === "/health") {
        return sendJson(res, 200, {
          status: "ok",
          service: "agent-service",
          uptime: { seconds: process.uptime() },
          time: new Date().toISOString(),
          config: {
            safe: config.safe(),
            trace: config.trace(),
          },
        });
      }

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
  const cleanupMs = config.INVENTORY_CLEANUP_MS;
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
    // eslint-disable-next-line no-console
    console.log(`[config] safe=${JSON.stringify(config.safe())}`);
    // eslint-disable-next-line no-console
    console.log(`[config] trace=${JSON.stringify(config.trace())}`);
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

