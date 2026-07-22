const http = require("http");
const https = require("https");
const os = require("os");
const fs = require("fs");
const path = require("path");
const { InMemoryInventoryStore } = require("./store");
const { LogUploader } = require("./logUploader");
const { ProcessDiscoveryMonitor } = require("./processDiscovery");
const { Pm2DiscoveryMonitor } = require("./pm2Discovery");
const { runPackageCommandJob } = require("./packageCommandJobRunner");
const { runPm2ServiceActionJob } = require("./pm2ServiceActionJobRunner");
const { runServiceConfigUpdateJob } = require("./serviceConfigJobRunner");
const { ServiceConfigStore } = require("./serviceConfigStore");
const { applyServiceOverlay } = require("./inventoryMerge");
const { LocalUiBridge } = require("./localUiBridge");
const { SessionTaskBridge } = require("./sessionTaskBridge");
const { runInjectoRecipeJob } = require("./injectoRecipeJobRunner");
const hostMetrics = require("./hostMetrics");
const { resolveCognitoPools, resolveSafeConfig } = require("./serviceMeta");
const { resolveDiscoveryForInstance, alignDiscoveryTags } = require("./discoveryMeta");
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

function getBearerTokenHeader(req) {
  const auth = req.headers && req.headers.authorization ? String(req.headers.authorization) : "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : "";
}

function isLoopbackSocket(req) {
  const ra = req.socket && req.socket.remoteAddress ? String(req.socket.remoteAddress) : "";
  return ra === "127.0.0.1" || ra === "::1" || ra === "::ffff:127.0.0.1";
}

function allowAgentUi(req, expectedBearer) {
  if (!isLoopbackSocket(req)) return false;
  if (!expectedBearer) return true;
  return getBearerTokenHeader(req) === expectedBearer;
}

function agentUiPublicDir() {
  return path.join(__dirname, "..", "..", "agent-ui", "public");
}

function requestJson(method, urlString, token, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlString);
    const lib = u.protocol === "https:" ? https : http;
    const payload = body != null ? Buffer.from(JSON.stringify(body), "utf8") : Buffer.from("", "utf8");
    const headers = {
      "Content-Length": payload.length,
    };
    if (body != null) headers["Content-Type"] = "application/json; charset=utf-8";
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

function requestBinaryForJson(method, urlString, token, body, contentType, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlString);
    const lib = u.protocol === "https:" ? https : http;
    const payload = Buffer.isBuffer(body) ? body : Buffer.from(body || "");
    const headers = {
      "Content-Type": contentType || "application/octet-stream",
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

function requestText(method, urlString, headers, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlString);
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(
      {
        method,
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + (u.search || ""),
        headers: headers || {},
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          const statusCode = res.statusCode || 0;
          if (statusCode >= 200 && statusCode < 300) return resolve(String(data || "").trim());
          const err = new Error(`http ${statusCode}`);
          err.statusCode = statusCode;
          reject(err);
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error("timeout")));
    req.end();
  });
}

async function resolveAgentId() {
  const explicit = String(config.AGENT_ID || "").trim();
  if (explicit) return explicit;

  const metadataHost = "http://169.254.169.254";
  try {
    const token = await requestText(
      "PUT",
      `${metadataHost}/latest/api/token`,
      {
        "X-aws-ec2-metadata-token-ttl-seconds": "21600",
      },
      800,
    );
    if (token) {
      const tokenHeaders = { "X-aws-ec2-metadata-token": token };
      const instanceId = await requestText("GET", `${metadataHost}/latest/meta-data/instance-id`, tokenHeaders, 800);
      if (instanceId) return instanceId;
      const publicIp = await requestText("GET", `${metadataHost}/latest/meta-data/public-ipv4`, tokenHeaders, 800);
      if (publicIp) return publicIp;
    }
  } catch (_) {
    // not running on EC2 or metadata unavailable; fall through
  }

  return os.hostname();
}

async function main() {
  const port = config.AGENT_LOCAL_PORT;
  const host = config.AGENT_LOCAL_BIND;

  const leaseSecondsDefault = config.LEASE_SECONDS_DEFAULT;
  const nextHeartbeatSecondsDefault = config.NEXT_HEARTBEAT_SECONDS_DEFAULT;

  const store = new InMemoryInventoryStore({
    leaseSecondsDefault,
    nextHeartbeatSecondsDefault,
  });
  const resolvedAgentId = await resolveAgentId();
  const processDiscovery = new ProcessDiscoveryMonitor({
    store,
    agentId: resolvedAgentId,
    enabled: config.PROCESS_DISCOVERY_ENABLED,
    configPath: config.PROCESS_DISCOVERY_CONFIG ? String(config.PROCESS_DISCOVERY_CONFIG).trim() : null,
    pollMs: config.PROCESS_DISCOVERY_POLL_MS,
    debug: config.PROCESS_DISCOVERY_DEBUG,
  });
  const serviceConfigStore = new ServiceConfigStore({
    configDir: config.SERVICE_CONFIG_DIR ? String(config.SERVICE_CONFIG_DIR).trim() : null,
  });
  const pm2Discovery = new Pm2DiscoveryMonitor({
    store,
    agentId: resolvedAgentId,
    enabled: config.PM2_DISCOVERY_ENABLED,
    pollMs: config.PM2_DISCOVERY_POLL_MS,
    excludeNames: config.PM2_DISCOVERY_EXCLUDE,
    debug: config.PM2_DISCOVERY_DEBUG,
  });

  const controlPlaneBaseUrl = String(config.CONTROL_PLANE_BASE_URL || "").trim().replace(/\/+$/, "");
  const controlPlaneBootstrapToken = String(config.CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN || "").trim() || null;
  if (controlPlaneBaseUrl && !controlPlaneBootstrapToken) {
    throw new Error(
      "agent-service: CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN is required when CONTROL_PLANE_BASE_URL is configured",
    );
  }
  const controlPlaneTimeoutMs = config.CONTROL_PLANE_TIMEOUT_MS;
  const controlPlanePushMs = config.CONTROL_PLANE_PUSH_MS;
  const packageCommandJobPollMs = config.PACKAGE_COMMAND_JOB_POLL_MS;
  const agentId = resolvedAgentId;
  let packageJobInFlight = false;
  let lastPackageJobIdleLogMs = 0;
  const SUPPORTED_ASSIGNMENT_TYPES = new Set([
    "package_command",
    "pm2_service_action",
    "service_config_update",
    "injecto_recipe",
  ]);
  async function pollAgentJobsTick() {
    if (!controlPlaneBaseUrl || packageJobInFlight) return;
    packageJobInFlight = true;
    try {
      await ensureEnrolled();
      const data = await requestJson(
        "GET",
        `${controlPlaneBaseUrl}/api/v1/agents/${encodeURIComponent(agentId)}/assignments?since=0`,
        controlToken,
        null,
        controlPlaneTimeoutMs,
      );
      if (data && data.control_token) controlToken = data.control_token;
      const jobs = Array.isArray(data.pending_jobs) ? data.pending_jobs : [];
      const pendingJob = jobs.find((j) => j && SUPPORTED_ASSIGNMENT_TYPES.has(String(j.type || "")));
      if (!pendingJob) {
        const now = Date.now();
        if (now - lastPackageJobIdleLogMs > 60_000) {
          lastPackageJobIdleLogMs = now;
          // eslint-disable-next-line no-console
          console.log("[agent-jobs] poll: no queued jobs for agent_id=" + agentId);
        }
        return;
      }
      // eslint-disable-next-line no-console
      console.log("[agent-jobs] picked job " + pendingJob.job_id + " type=" + (pendingJob.type || "") + " ref=" + (pendingJob.command_ref || ""));
      if (pendingJob.type === "pm2_service_action") {
        await runPm2ServiceActionJob({
          job: pendingJob,
          agentId,
          controlPlaneBaseUrl,
          controlToken,
          requestJson,
          timeoutMs: Math.max(controlPlaneTimeoutMs, 60000),
        });
      } else if (pendingJob.type === "service_config_update") {
        await runServiceConfigUpdateJob({
          job: pendingJob,
          agentId,
          controlPlaneBaseUrl,
          controlToken,
          requestJson,
          timeoutMs: Math.max(controlPlaneTimeoutMs, 60000),
          configStore: serviceConfigStore,
        });
      } else if (pendingJob.type === "injecto_recipe") {
        await runInjectoRecipeJob({
          job: pendingJob,
          agentId,
          controlPlaneBaseUrl,
          controlToken,
          requestJson,
          timeoutMs: Math.max(controlPlaneTimeoutMs, 120000),
          localUiBridge,
          sessionTaskBridge,
          workDir: config.PACKAGE_COMMAND_JOB_WORK_DIR,
        });
      } else {
        await runPackageCommandJob({
          job: pendingJob,
          agentId,
          controlPlaneBaseUrl,
          controlToken,
          requestJson,
          timeoutMs: Math.max(controlPlaneTimeoutMs, 120000),
          localUiBridge,
          workDir: config.PACKAGE_COMMAND_JOB_WORK_DIR,
        });
      }
      // eslint-disable-next-line no-console
      console.log("[agent-jobs] finished job " + pendingJob.job_id);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[agent-jobs]", e && e.message ? e.message : e);
    } finally {
      packageJobInFlight = false;
    }
  }

  let controlToken = null;
  let lastPushStatus = { enabled: Boolean(controlPlaneBaseUrl), enrolled: false, last_error: null, last_push_at: null };
  let lastHeartbeatPayload = null;

  const logBucketRaw = config.LOG_UPLOAD_S3_BUCKET;
  const logUploadMode = String(config.LOG_UPLOAD_MODE || "s3").trim().toLowerCase();
  const logBucket = (logBucketRaw || "").trim() || null;
  const logRegion = (config.LOG_UPLOAD_S3_REGION || config.AWS_REGION || "us-east-1").trim();
  const logPrefix = config.LOG_UPLOAD_S3_PREFIX.replace(/^\/+|\/+$/g, "");
  const logIntervalMs = config.LOG_UPLOAD_INTERVAL_MS;
  const logMaxBytes = config.LOG_UPLOAD_MAX_BYTES;
  const logVerbose = config.LOG_UPLOAD_VERBOSE;

  if (logUploadMode === "s3" && !logBucket && String(config.CONTROL_PLANE_LOGS_S3_BUCKET || "").trim()) {
    // eslint-disable-next-line no-console
    console.warn(
      "[log-upload] LOG_UPLOAD_S3_BUCKET is not set, but CONTROL_PLANE_LOGS_S3_BUCKET is. " +
        "The agent reads only LOG_UPLOAD_* (same bucket/prefix as control-plane). Set LOG_UPLOAD_S3_BUCKET.",
    );
  }
  // eslint-disable-next-line no-console
  console.log(
    `[log-upload] configured: mode=${logUploadMode} bucket=${logBucket || "(none)"} region=${logRegion} prefix=${logPrefix} interval_ms=${logIntervalMs} max_bytes=${logMaxBytes} verbose=${logVerbose}`,
  );

  async function uploadLogViaControlPlane(args) {
    if (!controlPlaneBaseUrl) throw new Error("control_plane_base_url_required");
    await ensureEnrolled();
    const qs = new URLSearchParams({
      agent_id: agentId,
      service_type: String(args.serviceType || ""),
      instance_key: String(args.instanceKey || ""),
      file_basename: path.basename(args.absPath),
      source_path: String(args.absPath || "").slice(0, 1024),
      upload_truncated: Boolean(args.truncated) ? "true" : "false",
      original_size: String(Number(args.size || 0)),
      mtime_ms: String(Number(args.mtimeMs || 0)),
    });
    const resp = await requestBinaryForJson(
      "POST",
      `${controlPlaneBaseUrl}/api/v1/agents/${encodeURIComponent(agentId)}/logs/upload?${qs.toString()}`,
      controlToken,
      args.body,
      "text/plain; charset=utf-8",
      controlPlaneTimeoutMs,
    );
    if (resp && resp.control_token) controlToken = resp.control_token;
    return resp;
  }

  const logUploader = new LogUploader({
    store,
    agentId,
    mode: logUploadMode,
    bucket: logBucket,
    region: logRegion,
    prefix: logPrefix,
    intervalMs: logIntervalMs,
    maxUploadBytes: logMaxBytes,
    verbose: logVerbose,
    uploadViaControlPlane: uploadLogViaControlPlane,
  });
  let logUploadTimer = null;
  let logUploadTickInFlight = false;
  async function runLogUploadTick() {
    if (logUploadTickInFlight) {
      if (logVerbose) {
        // eslint-disable-next-line no-console
        console.log("[log-upload] skip tick: previous tick still in progress");
      }
      return;
    }
    logUploadTickInFlight = true;
    try {
      await logUploader.tick();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[log-upload] tick failed:", err && err.message ? err.message : err);
    } finally {
      logUploadTickInFlight = false;
    }
  }
  if (logUploader.enabled()) {
    // eslint-disable-next-line no-console
    console.log(`[log-upload] started: first tick now, then every ${logIntervalMs}ms`);
    logUploadTimer = setInterval(() => {
      runLogUploadTick().catch(() => {});
    }, logIntervalMs);
    runLogUploadTick().catch(() => {});
  } else {
    // eslint-disable-next-line no-console
    console.warn("[log-upload] disabled (set LOG_UPLOAD_S3_BUCKET to enable S3 uploads)");
  }

  async function ensureEnrolled() {
    if (!controlPlaneBaseUrl) return;
    if (controlToken) return;
    const hostFacts = await hostMetrics.buildHostFacts();
    const resp = await requestJson(
      "POST",
      `${controlPlaneBaseUrl}/api/v1/agents/enroll`,
      controlPlaneBootstrapToken,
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

  async function buildHeartbeatPayload() {
    await serviceConfigStore.reload();
    const snapshot = store.getInventorySnapshot(Date.now());
    const pids = snapshot.map((x) => x.pid).filter((pid) => pid != null);
    // Sample system CPU before injecto/process PowerShell probes inflate WMI-style snapshots.
    const systemMetrics = await hostMetrics.collectSystemMetrics();
    const [hostFacts, processMetricsByPid] = await Promise.all([
      hostMetrics.buildHostFacts(),
      hostMetrics.collectProcessMetrics(pids),
    ]);

    const pidCounts = new Map();
    for (const x of snapshot) {
      if (x.pid == null) continue;
      const n = Number(x.pid);
      if (!Number.isFinite(n) || n <= 0) continue;
      pidCounts.set(n, (pidCounts.get(n) || 0) + 1);
    }

    const serviceInstances = snapshot.map((x) => {
      const overlay = serviceConfigStore.get(x.service_type, x.instance_key);
      const mergedMeta = applyServiceOverlay(x.meta || {}, overlay);
      const processMetrics = hostMetrics.metricsForPid(processMetricsByPid, x.pid);
      const appStartedAt = mergedMeta.started_at ? mergedMeta.started_at : null;
      const cognito = resolveCognitoPools(mergedMeta);
      const discovery = resolveDiscoveryForInstance(mergedMeta, x.instance_key, agentId);
      const tags = alignDiscoveryTags(
        mergedMeta.tags && typeof mergedMeta.tags === "object" ? mergedMeta.tags : {},
        discovery,
      );
      const pidNum = x.pid != null ? Number(x.pid) : null;
      const sharedPid =
        pidNum != null && Number.isFinite(pidNum) && pidNum > 0 ? (pidCounts.get(pidNum) || 0) > 1 : false;
      return {
        service_type: x.service_type,
        instance_key: x.instance_key,
        version: x.version,
        pid: x.pid,
        tags,
        group: mergedMeta.group && typeof mergedMeta.group === "object" ? mergedMeta.group : undefined,
        links: Array.isArray(mergedMeta.links) ? mergedMeta.links : undefined,
        counters: mergedMeta.counters && typeof mergedMeta.counters === "object" ? mergedMeta.counters : {},
        health: mergedMeta.health && typeof mergedMeta.health === "object" ? mergedMeta.health : undefined,
        install_root: mergedMeta.install_root ? mergedMeta.install_root : null,
        config_roots: Array.isArray(mergedMeta.config_roots) ? mergedMeta.config_roots : [],
        config_files: Array.isArray(mergedMeta.config_files) ? mergedMeta.config_files : [],
        log_targets: Array.isArray(mergedMeta.log_targets) ? mergedMeta.log_targets : [],
        safe_config: resolveSafeConfig(mergedMeta),
        cognito_pools: cognito.cognito_pools,
        cognito_pools_error: cognito.cognito_pools_error,
        discovery,
        shared_pid: sharedPid,
        last_started_at: processMetrics && processMetrics.started_at ? processMetrics.started_at : appStartedAt,
        process_metrics: processMetrics || undefined,
      };
    });

    return {
      agent_id: agentId,
      host_facts: hostFacts,
      host_status: {
        health: { status: "ok" },
        uptime_seconds: Math.floor(process.uptime()),
        system: systemMetrics,
        log_upload: {
          mode: logUploadMode,
          last_run: logUploader.lastRun || null,
          last_error: logUploader.lastError || null,
        },
      },
      service_instances: serviceInstances,
    };
  }

  async function pushInventoryTick() {
    if (!controlPlaneBaseUrl) return;
    try {
      await ensureEnrolled();
      const payload = await buildHeartbeatPayload();
      lastHeartbeatPayload = payload;

      const hbResp = await requestJson(
        "POST",
        `${controlPlaneBaseUrl}/api/v1/agents/${encodeURIComponent(agentId)}/heartbeat`,
        controlToken,
        payload,
        controlPlaneTimeoutMs,
      );
      if (hbResp && hbResp.control_token) {
        controlToken = hbResp.control_token;
      }
      lastPushStatus.last_push_at = new Date().toISOString();
      lastPushStatus.last_error = null;
    } catch (e) {
      // token may be stale after server restart or host can be invalidated on control-plane
      const statusCode = e && e.statusCode ? Number(e.statusCode) : 0;
      const errorCode = e && e.body && e.body.error ? String(e.body.error) : "";
      if (statusCode === 401 || (statusCode === 404 && errorCode === "unknown_agent")) {
        controlToken = null;
        lastPushStatus.enrolled = false;
      }
      lastPushStatus.last_error = e && e.message ? e.message : String(e);
    }
  }

  const localUiBridge = new LocalUiBridge();
  const sessionTaskBridge = new SessionTaskBridge();
  const agentUiBearer = String(config.AGENT_UI_BEARER_TOKEN || "").trim();

  function allowUiLoopback(req) {
    return isLoopbackSocket(req);
  }

  function allowUiApi(req) {
    if (!isLoopbackSocket(req)) return false;
    if (!agentUiBearer) return true;
    return getBearerTokenHeader(req) === agentUiBearer;
  }

  function serveAgentUiStatic(res, pathnameUrl) {
    const base = agentUiPublicDir();
    let rel = pathnameUrl.replace(/^\/v1\/ui\/?/, "");
    if (!rel || rel === "") rel = "index.html";
    if (rel.includes("..") || rel.includes("\\")) return sendJson(res, 404, { error: "not_found" });
    const full = path.resolve(path.join(base, rel));
    const baseResolved = path.resolve(base);
    if (!full.startsWith(baseResolved + path.sep) && full !== baseResolved) return sendJson(res, 404, { error: "not_found" });
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return sendJson(res, 404, { error: "not_found" });
    const ext = path.extname(full).toLowerCase();
    let text = fs.readFileSync(full, "utf8");
    if (ext === ".html") {
      const bootstrap = JSON.stringify({ bearer_token: agentUiBearer || null, agent_id: agentId });
      text = text.replace("__AGENT_UI_BOOTSTRAP_JSON__", bootstrap);
    }
    const types = {
      ".html": "text/html; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
    };
    const ct = types[ext] || "application/octet-stream";
    const buf = Buffer.from(text, "utf8");
    res.statusCode = 200;
    res.setHeader("Content-Type", ct);
    res.setHeader("Content-Length", buf.length);
    res.setHeader("Cache-Control", "no-store");
    return res.end(buf);
  }

  async function fetchQueuedPackageJobsFromControlPlane() {
    if (!controlPlaneBaseUrl) return [];
    try {
      await ensureEnrolled();
      const data = await requestJson(
        "GET",
        `${controlPlaneBaseUrl}/api/v1/agents/${encodeURIComponent(agentId)}/assignments?since=0`,
        controlToken,
        null,
        controlPlaneTimeoutMs,
      );
      if (data && data.control_token) controlToken = data.control_token;
      const jobs = Array.isArray(data.pending_jobs) ? data.pending_jobs : [];
      return jobs
        .filter((j) => j && j.type === "package_command")
        .map((j) => ({
          job_id: j.job_id,
          command_ref: j.command_ref || null,
          disruptive: Boolean(j.disruptive),
          created_at: j.created_at || null,
          package_key: j.package && j.package.package_key ? j.package.package_key : null,
          ui_status: "queued_on_control_plane",
        }));
    } catch {
      return [];
    }
  }

  async function buildPendingActionsResponse() {
    const st = localUiBridge.getPendingState();
    let queued_package_jobs = await fetchQueuedPackageJobsFromControlPlane();
    const activeUiJobIds = new Set((st.actions || []).map((a) => String(a.job_id || "")).filter(Boolean));
    queued_package_jobs = queued_package_jobs.filter((q) => !activeUiJobIds.has(String(q.job_id)));

    const awaiting_ui_count = st.awaiting_count;
    const queued_control_plane_count = queued_package_jobs.length;
    const total_package_backlog = awaiting_ui_count + queued_control_plane_count;
    const backlogFingerprint = [
      ...Array.from(activeUiJobIds),
      ...queued_package_jobs.map((q) => String(q.job_id)),
    ]
      .filter(Boolean)
      .sort()
      .join("|");

    return {
      ...st,
      queued_package_jobs,
      awaiting_ui_count,
      queued_control_plane_count,
      total_package_backlog,
      awaiting_count: total_package_backlog,
      awaiting_fingerprint: backlogFingerprint,
    };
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
          // config: {
          //   safe: config.safe(),
          //   trace: config.trace(),
          // },
        });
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
      if (method === "GET" && pathname === "/v1/debug/heartbeat-payload") {
        const payload = await buildHeartbeatPayload();
        return sendJson(res, 200, {
          payload,
          last_pushed_at: lastPushStatus.last_push_at,
          note: "Same JSON body as POST /api/v1/agents/{agent_id}/heartbeat on control-plane",
          server_time: new Date().toISOString(),
        });
      }

      if (method === "GET" && pathname === "/v1/ui/pending-actions") {
        if (!allowUiApi(req)) return sendJson(res, 403, { error: "forbidden" });
        const payload = await buildPendingActionsResponse();
        return sendJson(res, 200, { ...payload, server_time: new Date().toISOString() });
      }

      if (method === "GET" && pathname === "/v1/ui/session-tasks") {
        if (!allowUiApi(req)) return sendJson(res, 403, { error: "forbidden" });
        return sendJson(res, 200, {
          tasks: sessionTaskBridge.listPending(),
          server_time: new Date().toISOString(),
        });
      }

      if (method === "POST" && pathname.match(/^\/v1\/ui\/session-tasks\/[^/]+\/complete$/)) {
        if (!allowUiApi(req)) return sendJson(res, 403, { error: "forbidden" });
        const m = pathname.match(/^\/v1\/ui\/session-tasks\/([^/]+)\/complete$/);
        const taskId = decodeURIComponent(m[1]);
        let raw = "";
        try {
          raw = await readRequestBody(req);
        } catch (e) {
          const msg = e && e.message ? e.message : String(e);
          if (msg === "payload_too_large") return sendJson(res, 413, { error: "payload_too_large" });
          throw e;
        }
        let body = {};
        try {
          body = raw ? JSON.parse(raw) : {};
        } catch (_) {
          body = {};
        }
        const result = sessionTaskBridge.complete(taskId, body);
        if (!result.ok) return sendJson(res, 404, { error: result.error || "unknown_task", task_id: taskId });
        return sendJson(res, 200, { ok: true, task_id: taskId });
      }

      if (method === "GET" && (pathname === "/v1/ui" || pathname === "/v1/ui/" || pathname.startsWith("/v1/ui/"))) {
        if (!allowUiLoopback(req)) return sendJson(res, 403, { error: "forbidden" });
        return serveAgentUiStatic(res, pathname);
      }

      if (method === "POST" && pathname === "/v1/ui/postpone-queue") {
        if (!allowUiApi(req)) return sendJson(res, 403, { error: "forbidden" });
        let raw = "";
        try {
          raw = await readRequestBody(req);
        } catch (e) {
          const msg = e && e.message ? e.message : String(e);
          if (msg === "payload_too_large") return sendJson(res, 413, { error: "payload_too_large" });
          throw e;
        }
        let minutes = 10;
        try {
          const p = raw ? JSON.parse(raw) : {};
          if (p && p.minutes != null) minutes = Number(p.minutes);
        } catch (_) {
          minutes = 10;
        }
        const result = localUiBridge.postponeEntireQueue(minutes);
        if (!result.ok) {
          return sendJson(res, 400, { error: result.error || "postpone_failed" });
        }
        const m = Math.max(1, Math.min(120, Number.isFinite(minutes) ? minutes : 10));
        return sendJson(res, 200, {
          ok: true,
          postponed_minutes: m,
          postponed_until: result.postponed_until,
          awaiting_count: result.awaiting_count,
        });
      }

      const uiActionPost = pathname.match(/^\/v1\/ui\/actions\/([^/]+)\/(approve|cancel|defer)$/);
      if (method === "POST" && uiActionPost) {
        if (!allowUiApi(req)) return sendJson(res, 403, { error: "forbidden" });
        const actionId = decodeURIComponent(uiActionPost[1]);
        const verb = uiActionPost[2];
        let ok = false;
        if (verb === "approve") ok = localUiBridge.approve(actionId);
        else if (verb === "cancel") ok = localUiBridge.cancel(actionId);
        else ok = localUiBridge.defer(actionId);
        if (!ok) return sendJson(res, 404, { error: "unknown_action", action_id: actionId });
        return sendJson(res, 200, { ok: true, action_id: actionId, decision: verb });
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
  let packageJobTimer = null;
  if (controlPlaneBaseUrl && packageCommandJobPollMs > 0) {
    packageJobTimer = setInterval(() => {
      pollAgentJobsTick().catch(() => {});
    }, packageCommandJobPollMs);
    pollAgentJobsTick().catch(() => {});
  }
  processDiscovery.start();
  pm2Discovery.start();
  serviceConfigStore.reload().catch(() => {});
  // initial push attempt
  pushInventoryTick().catch(() => {});

  server.listen(port, host, () => {
    // eslint-disable-next-line no-console
    console.log(`agent-service listening on http://${host}:${port} (loopback only)`);
    // eslint-disable-next-line no-console
    console.log(`[agent-ui] open http://${host}:${port}/v1/ui/ when jobs use require_user_approval (API needs Bearer if AGENT_UI_BEARER_TOKEN is set)`);
    // eslint-disable-next-line no-console
    console.log(`agent-service pid=${process.pid}`);
    // eslint-disable-next-line no-console
    //console.log(`[config] safe=${JSON.stringify(config.safe())}`);
    // eslint-disable-next-line no-console
    console.table(config.trace());
  });

  process.on("SIGINT", () => {
    clearInterval(cleanupTimer);
    clearInterval(pushTimer);
    if (packageJobTimer) clearInterval(packageJobTimer);
    processDiscovery.stop();
    pm2Discovery.stop();
    if (logUploadTimer) clearInterval(logUploadTimer);
    server.close(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    clearInterval(cleanupTimer);
    clearInterval(pushTimer);
    if (packageJobTimer) clearInterval(packageJobTimer);
    processDiscovery.stop();
    pm2Discovery.stop();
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

