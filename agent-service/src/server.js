const http = require("http");
const https = require("https");
const os = require("os");
const fs = require("fs");
const path = require("path");
const { InMemoryInventoryStore } = require("./store");
const { LogUploader } = require("./logUploader");
const { createTickGate } = require("./logUploadTickGate");
const { ProcessDiscoveryMonitor } = require("./processDiscovery");
const { Pm2DiscoveryMonitor, dropSamePidOrphans } = require("./pm2Discovery");
const { runPackageCommandJob, isProcessAlive } = require("./packageCommandJobRunner");
const { runPm2ServiceActionJob } = require("./pm2ServiceActionJobRunner");
const { runServiceConfigUpdateJob } = require("./serviceConfigJobRunner");
const { ServiceConfigStore } = require("./serviceConfigStore");
const { applyServiceOverlay } = require("./inventoryMerge");
const { LocalUiBridge } = require("./localUiBridge");
const { SessionTaskBridge } = require("./sessionTaskBridge");
const { CancelSignal } = require("./cancelSignal");
const { runInjectoRecipeJob } = require("./injectoRecipeJobRunner");
const hostMetrics = require("./hostMetrics");
const { resolveCognitoPools, resolveSafeConfig } = require("./serviceMeta");
const { resolveDiscoveryForInstance, alignDiscoveryTags, ensureAppRegisterProvenance } = require("./discoveryMeta");
const config = require("./config");
const sleepControl = require("./sleepControl");

function applyAppInventoryAndDropPm2Aliases(store, payload, opts = {}) {
  const stamped = ensureAppRegisterProvenance(payload, opts);
  const result = opts.heartbeat ? store.heartbeat(stamped) : store.register(stamped);
  if (result && result.unknown) return { stamped, result };
  const pid = stamped.pid != null ? Number(stamped.pid) : null;
  if (pid && Number.isFinite(pid) && pid > 0) {
    const snapshot = store.getInventorySnapshot();
    dropSamePidOrphans(
      store,
      snapshot,
      { service_type: stamped.service_type, instance_key: stamped.instance_key },
      pid,
    );
  }
  return { stamped, result };
}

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
  let currentJobId = null;
  let quietMode = false;
  let sleepDeferred = false;
  let sleepState = null;
  let wakeTimer = null;
  let sleepStartTimer = null;
  let sleepCheckTimer = null;
  let wakeJitterTimer = null;
  const sleepFile = sleepControl.resolveSleepFile(config.PACKAGE_COMMAND_JOB_WORK_DIR);
  const cancelSignal = new CancelSignal();
  let lastPackageJobIdleLogMs = 0;
  const SUPPORTED_ASSIGNMENT_TYPES = new Set([
    "package_command",
    "pm2_service_action",
    "service_config_update",
    "injecto_recipe",
  ]);
  /**
   * Self-heal a job control-plane still shows as active (running/downloading/awaiting_user) for
   * this agent, but that this agent process has no in-memory runner for at all (no
   * cancelCheckTimer, no livenessTimer, no "close" handler — nothing watching it). This happens
   * whenever agent-service restarts mid-job: the OS process it spawned may keep running (or may
   * already be gone) but the JS-side Promise/timers tracking it are simply gone with the old
   * process. Left alone, such a job — especially one an operator has also asked to cancel — would
   * show "cancelling…" forever, since nothing left alive would ever post it a terminal result.
   *
   * `activeJobPids` (from the assignments poll's `active_job_pids`) is every active job of this
   * agent's with a last-known pid; anything other than the job we're currently tracking in-process
   * is, by definition, orphaned from a prior lifetime. If its pid is no longer alive, report it
   * failed with a clear reason instead of leaving it stuck. (If the pid is still alive, we leave
   * it alone — this agent has no way to safely act on a job it never actually started tracking.)
   */
  async function reconcileOrphanedJobs(activeJobPids) {
    if (!Array.isArray(activeJobPids) || !activeJobPids.length) return;
    for (const entry of activeJobPids) {
      const orphanJobId = entry && entry.job_id ? String(entry.job_id) : "";
      const pid = entry ? Number(entry.pid) : NaN;
      if (!orphanJobId || !Number.isFinite(pid) || pid <= 0) continue;
      if (orphanJobId === currentJobId) continue; // owned by this poll tick's own in-flight job
      if (isProcessAlive(pid)) continue; // genuinely still running; nothing to reconcile (yet)
      try {
        await requestJson(
          "POST",
          `${controlPlaneBaseUrl}/api/v1/jobs/${encodeURIComponent(orphanJobId)}/result`,
          controlToken,
          {
            job_id: orphanJobId,
            agent_id: agentId,
            // "failed", not "cancelled": this agent has no way to know whether the operator
            // actually requested a cancel for this specific orphan, only that its process is
            // gone. Reporting the plain truth (with a self-explanatory reason) is safer than
            // guessing "cancelled" and potentially masking a real crash.
            state: "failed",
            exit_code: null,
            duration_seconds: null,
            cancelled: false,
            reason: "job_pid_not_found",
          },
          Math.max(controlPlaneTimeoutMs, 5000),
        );
        // eslint-disable-next-line no-console
        console.log(
          `[agent-jobs] reconciled orphaned job=${orphanJobId} pid=${pid} not found -> reported failed`,
        );
      } catch (e) {
        // Best-effort: e.g. job_already_terminal if it resolved some other way between polls.
        // eslint-disable-next-line no-console
        console.warn(
          `[agent-jobs] orphan reconciliation for job=${orphanJobId} failed (will retry next poll): ${e && e.message ? e.message : e}`,
        );
      }
    }
  }

  async function pollAgentJobsTick() {
    if (!controlPlaneBaseUrl || quietMode || packageJobInFlight) return;
    packageJobInFlight = true;
    try {
      await ensureEnrolled();
      const pollTimeoutMs = Math.max(controlPlaneTimeoutMs, 15_000);
      let data;
      try {
        data = await requestJson(
          "GET",
          `${controlPlaneBaseUrl}/api/v1/agents/${encodeURIComponent(agentId)}/assignments?since=0`,
          controlToken,
          null,
          pollTimeoutMs,
        );
      } catch (e) {
        const statusCode = e && e.statusCode ? Number(e.statusCode) : 0;
        if (statusCode !== 401) throw e;
        // Token invalidated by concurrent enroll/rotate — re-enroll once and retry.
        controlToken = null;
        lastPushStatus.enrolled = false;
        await ensureEnrolled();
        data = await requestJson(
          "GET",
          `${controlPlaneBaseUrl}/api/v1/agents/${encodeURIComponent(agentId)}/assignments?since=0`,
          controlToken,
          null,
          pollTimeoutMs,
        );
      }
      if (data && data.control_token) controlToken = data.control_token;
      // Runs regardless of whether there's a new job to pick up below — this is precisely most
      // useful right after this agent process has just (re)started with nothing in flight yet,
      // which is exactly when a job from a previous process lifetime would otherwise be silently
      // abandoned by everyone.
      await reconcileOrphanedJobs(data && data.active_job_pids).catch((e) => {
        // eslint-disable-next-line no-console
        console.warn("[agent-jobs] orphan reconciliation pass failed:", e && e.message ? e.message : e);
      });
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
      // Lets the un-gated cancel-poll (below) know which job_id's cancel status actually matters
      // right now, and lets a runner check cancelSignal.isCancelled(pendingJob.job_id).
      currentJobId = pendingJob.job_id;

      // Job runners must always use the live control token: heartbeat / log-upload may rotate it mid-job.
      const getControlToken = () => controlToken;
      const jobRequestJson = async (method, url, _token, body, timeoutMs) => {
        const attempt = async () => {
          const resp = await requestJson(method, url, controlToken, body, timeoutMs);
          if (resp && resp.control_token) controlToken = resp.control_token;
          return resp;
        };
        try {
          return await attempt();
        } catch (e) {
          const statusCode = e && e.statusCode ? Number(e.statusCode) : 0;
          const msg = e && e.message ? String(e.message) : String(e);
          if (statusCode === 401 || /ECONNRESET|ECONNREFUSED|socket hang up/i.test(msg)) {
            if (statusCode === 401) {
              controlToken = null;
              lastPushStatus.enrolled = false;
              await ensureEnrolled();
            }
            await new Promise((r) => setTimeout(r, 400));
            return attempt();
          }
          throw e;
        }
      };

      const jobCommon = {
        agentId,
        controlPlaneBaseUrl,
        controlToken,
        getControlToken,
        requestJson: jobRequestJson,
        // Retry budget for downloads: arena/on-prem hosts sit behind whatever network the venue
        // provides, unlike control-plane's own well-behaved AWS link.
        downloadMaxAttempts: config.PACKAGE_DOWNLOAD_MAX_ATTEMPTS,
        downloadRetryBaseMs: config.PACKAGE_DOWNLOAD_RETRY_BASE_MS,
        cancelSignal,
        deferDefaultMinutes: config.PACKAGE_DEFER_DEFAULT_MINUTES,
      };

      if (pendingJob.type === "pm2_service_action") {
        await runPm2ServiceActionJob({
          job: pendingJob,
          ...jobCommon,
          timeoutMs: Math.max(controlPlaneTimeoutMs, 60000),
        });
      } else if (pendingJob.type === "service_config_update") {
        await runServiceConfigUpdateJob({
          job: pendingJob,
          ...jobCommon,
          timeoutMs: Math.max(controlPlaneTimeoutMs, 60000),
          configStore: serviceConfigStore,
        });
      } else if (pendingJob.type === "injecto_recipe") {
        await runInjectoRecipeJob({
          job: pendingJob,
          ...jobCommon,
          timeoutMs: Math.max(controlPlaneTimeoutMs, 120000),
          localUiBridge,
          sessionTaskBridge,
          workDir: config.PACKAGE_COMMAND_JOB_WORK_DIR,
        });
      } else {
        await runPackageCommandJob({
          job: pendingJob,
          ...jobCommon,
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
      // The job is done (however it ended) and has reported its terminal state to control-plane
      // by this point, so any cancel signal for it is now moot — drop it to avoid the CancelSignal
      // maps growing without bound over the agent's lifetime.
      if (currentJobId) cancelSignal.clear(currentJobId);
      currentJobId = null;
      packageJobInFlight = false;
      if (sleepState && !quietMode) tryEnterQuiet();
    }
  }

  /**
   * Fast, un-gated check for an operator cancel request against the job presently in flight.
   *
   * Deliberately does NOT share `pollAgentJobsTick`'s `packageJobInFlight` gate: that poll is a
   * no-op for a job's entire run (single-in-flight-job-per-agent design), which is exactly the
   * window a cancel needs to reach the agent in. Cheap to run often since it's a plain no-op
   * (no HTTP call at all) whenever nothing is in flight.
   */
  async function pollCancelSignalTick() {
    if (!controlPlaneBaseUrl || !packageJobInFlight || !currentJobId) return;
    try {
      const data = await requestJson(
        "GET",
        `${controlPlaneBaseUrl}/api/v1/agents/${encodeURIComponent(agentId)}/assignments?since=0`,
        controlToken,
        null,
        Math.max(controlPlaneTimeoutMs, 5000),
      );
      if (data && data.control_token) controlToken = data.control_token;
      cancelSignal.reconcile(data && data.cancelled_job_ids);
    } catch (e) {
      // Best-effort: a failed cancel-check must never crash or block the running job. It's
      // retried on the next tick; the job's existing timeout/liveness mechanisms remain the
      // backstop if control-plane stays unreachable for the whole run.
      // eslint-disable-next-line no-console
      console.error("[agent-jobs] cancel-poll failed, will retry:", e && e.message ? e.message : e);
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
    const qs = new URLSearchParams({
      agent_id: agentId,
      service_type: String(args.serviceType || ""),
      instance_key: String(args.instanceKey || ""),
      file_basename: path.basename(args.absPath),
      file_rel: String(args.relPath || path.basename(args.absPath)),
      source_path: String(args.absPath || "").slice(0, 1024),
      upload_truncated: Boolean(args.truncated) ? "true" : "false",
      original_size: String(Number(args.size || 0)),
      mtime_ms: String(Number(args.mtimeMs || 0)),
    });
    const url = `${controlPlaneBaseUrl}/api/v1/agents/${encodeURIComponent(agentId)}/logs/upload?${qs.toString()}`;
    const uploadTimeoutMs = Math.max(controlPlaneTimeoutMs, 30_000);
    const attempt = async () => {
      await ensureEnrolled();
      const resp = await requestBinaryForJson(
        "POST",
        url,
        controlToken,
        args.body,
        "text/plain; charset=utf-8",
        uploadTimeoutMs,
      );
      if (resp && resp.control_token) controlToken = resp.control_token;
      return resp;
    };
    try {
      return await attempt();
    } catch (e) {
      const statusCode = e && e.statusCode ? Number(e.statusCode) : 0;
      if (statusCode !== 401) throw e;
      controlToken = null;
      lastPushStatus.enrolled = false;
      return attempt();
    }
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
    agentConsoleLogGlobs: config.AGENT_CONSOLE_LOG_GLOBS,
    uploadViaControlPlane: uploadLogViaControlPlane,
  });
  let logUploadTimer = null;
  const logUploadGate = createTickGate(async () => {
    await logUploader.tick();
  });
  async function runLogUploadTick() {
    try {
      const result = await logUploadGate.tick();
      if (result && result.skipped && logVerbose) {
        // eslint-disable-next-line no-console
        console.log("[log-upload] skip tick: previous tick still in progress");
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[log-upload] tick failed:", err && err.message ? err.message : err);
    }
  }
  function startLogUploadLoop() {
    if (!logUploader.enabled() || quietMode || logUploadTimer) return;
    // eslint-disable-next-line no-console
    console.log(`[log-upload] started: first tick now, then every ${logIntervalMs}ms`);
    logUploadTimer = setInterval(() => {
      if (quietMode) return;
      runLogUploadTick().catch(() => {});
    }, logIntervalMs);
    runLogUploadTick().catch(() => {});
  }
  function stopLogUploadLoop() {
    if (logUploadTimer) clearInterval(logUploadTimer);
    logUploadTimer = null;
  }
  if (!logUploader.enabled()) {
    // eslint-disable-next-line no-console
    console.warn("[log-upload] disabled (set LOG_UPLOAD_S3_BUCKET to enable S3 uploads)");
  }

  let enrollInFlight = null;
  async function ensureEnrolled() {
    if (!controlPlaneBaseUrl) return;
    if (controlToken) return;
    if (enrollInFlight) return enrollInFlight;
    enrollInFlight = (async () => {
      try {
        // Another waiter may have enrolled while we were queued.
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
          Math.max(controlPlaneTimeoutMs, 15_000),
        );
        controlToken = resp.control_token;
        lastPushStatus.enrolled = true;
      } finally {
        enrollInFlight = null;
      }
    })();
    return enrollInFlight;
  }

  function sleepSupported() {
    return process.platform === "win32";
  }

  /** Keepalive during Windows sleep. No child processes, no disk, no host facts. */
  function buildLightweightHeartbeatPayload() {
    return {
      agent_id: agentId,
      sleeping: true,
      host_status: {
        health: { status: "ok" },
        uptime_seconds: Math.floor(process.uptime()),
        system: hostMetrics.collectLightweightSystemMetrics(),
      },
    };
  }

  async function buildHeartbeatPayload() {
    await serviceConfigStore.reload();
    const snapshot = store.getInventorySnapshot(Date.now());
    const pids = snapshot.map((x) => x.pid).filter((pid) => pid != null);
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

  let pushInFlight = false;
  async function pushInventoryTick() {
    if (!controlPlaneBaseUrl) return;
    if (pushInFlight) return;
    pushInFlight = true;
    try {
      await ensureEnrolled();
      const payload = quietMode ? buildLightweightHeartbeatPayload() : await buildHeartbeatPayload();
      if (sleepDeferred && sleepState) {
        payload.sleep_ack = {
          window_id: sleepState.window_id,
          phase: "deferred",
          reason: "in_flight_job",
        };
      }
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
      applyHeartbeatSleep(hbResp);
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
    } finally {
      pushInFlight = false;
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
    if (!controlPlaneBaseUrl) return { queued: [], deferred: [] };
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
      const queued = jobs
        .filter((j) => j && j.type === "package_command")
        .map((j) => ({
          job_id: j.job_id,
          command_ref: j.command_ref || null,
          disruptive: Boolean(j.disruptive),
          created_at: j.created_at || null,
          package_key: j.package && j.package.package_key ? j.package.package_key : null,
          ui_status: "queued_on_control_plane",
        }));
      // Jobs withheld by a defer's retry_after don't appear in pending_jobs at all (that's what
      // makes them not-yet-eligible) — control-plane surfaces them separately so the very operator
      // who deferred one isn't left unable to see it, or find its own "Run now" button, until the
      // snooze happens to elapse on its own (see docs/review-2026-07.md / improvement-plan.md 0.1).
      const deferred = Array.isArray(data.deferred_jobs)
        ? data.deferred_jobs.map((j) => ({
            job_id: j.job_id,
            command_ref: j.command_ref || null,
            package_key: j.package_key || null,
            disruptive: Boolean(j.disruptive),
            retry_after: j.retry_after || null,
            defer_count: j.defer_count || 0,
            ui_status: "deferred",
          }))
        : [];
      return { queued, deferred };
    } catch {
      return { queued: [], deferred: [] };
    }
  }

  /** Agent-ui's local "Run now": forwards to control-plane using the agent's own control_token
   * (dual-authed on that side — see control-plane's POST /api/v1/jobs/{id}/run-now route). */
  async function runJobNowOnControlPlane(jobId) {
    if (!controlPlaneBaseUrl) throw new Error("control_plane_not_configured");
    await ensureEnrolled();
    const data = await requestJson(
      "POST",
      `${controlPlaneBaseUrl}/api/v1/jobs/${encodeURIComponent(jobId)}/run-now`,
      controlToken,
      { agent_id: agentId },
      controlPlaneTimeoutMs,
    );
    return data;
  }

  async function buildPendingActionsResponse() {
    const st = localUiBridge.getPendingState();
    const cpJobs = await fetchQueuedPackageJobsFromControlPlane();
    const activeUiJobIds = new Set((st.actions || []).map((a) => String(a.job_id || "")).filter(Boolean));
    const queued_package_jobs = cpJobs.queued.filter((q) => !activeUiJobIds.has(String(q.job_id)));
    const deferred_package_jobs = cpJobs.deferred.filter((q) => !activeUiJobIds.has(String(q.job_id)));

    const awaiting_ui_count = st.awaiting_count;
    const queued_control_plane_count = queued_package_jobs.length;
    // Deferred jobs are deliberately NOT counted in total_package_backlog/awaiting_count, and NOT
    // folded into the fingerprint below: they are not waiting on this operator right now (that's
    // the whole point of a defer). awaiting_fingerprint is what launcher/poll-open.mjs treats as
    // "there is pending work" — it keeps popping the browser window open and stealing focus
    // (raise + topmost, on a poll timer) for as long as this stays non-empty. A deferred job's
    // job_id used to be included here, which meant the launcher could never see an "empty" state
    // and kept re-raising the window every few seconds on top of whatever the operator was doing,
    // even though nothing about a deferred job actually needs them right now. It must stay out
    // until the job is either due again (back in queued_package_jobs / an actual approval action)
    // or run now — not just visible in the read-only deferred_package_jobs list below.
    const total_package_backlog = awaiting_ui_count + queued_control_plane_count;
    const backlogFingerprint = [...Array.from(activeUiJobIds), ...queued_package_jobs.map((q) => String(q.job_id))]
      .filter(Boolean)
      .sort()
      .join("|");

    return {
      ...st,
      queued_package_jobs,
      deferred_package_jobs,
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
      if ((method === "GET" || method === "POST") && pathname === "/v1/debug/log-upload") {
        req.setTimeout(10 * 60 * 1000);
        res.setTimeout(10 * 60 * 1000);
        if (logUploader.enabled()) {
          try {
            await logUploadGate.runExclusive(async () => {
              logUploader.resetSkipCache();
              await logUploader.tick();
            });
          } catch (err) {
            return sendJson(res, 500, {
              ok: false,
              error: "log_upload_reinit_failed",
              enabled: true,
              last_run: logUploader.lastRun,
              last_error: logUploader.lastError || (err && err.message ? err.message : String(err)),
            });
          }
        }
        return sendJson(res, 200, {
          ok: true,
          enabled: logUploader.enabled(),
          skip_cache_cleared: logUploader.enabled(),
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

      // Operator or DevOps says "don't wait out the snooze" on a deferred (queued, retry_after
      // in the future) job shown in the "Queued on control plane" list — forwards to control-plane
      // using this agent's own control_token (see the dual-authed route there).
      const uiRunNowMatch = pathname.match(/^\/v1\/ui\/jobs\/([^/]+)\/run-now$/);
      if (method === "POST" && uiRunNowMatch) {
        if (!allowUiApi(req)) return sendJson(res, 403, { error: "forbidden" });
        const jobId = decodeURIComponent(uiRunNowMatch[1]);
        try {
          const result = await runJobNowOnControlPlane(jobId);
          return sendJson(res, 200, result);
        } catch (e) {
          const statusCode = e && e.statusCode ? Number(e.statusCode) : 502;
          const errBody = e && e.body && typeof e.body === "object" ? e.body : {};
          return sendJson(res, statusCode, {
            error: errBody.error || (e && e.message ? e.message : "run_now_failed"),
            job_id: jobId,
          });
        }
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

      const uiActionPost = pathname.match(/^\/v1\/ui\/actions\/([^/]+)\/(approve|cancel|defer|prepare)$/);
      if (method === "POST" && uiActionPost) {
        if (!allowUiApi(req)) return sendJson(res, 403, { error: "forbidden" });
        const actionId = decodeURIComponent(uiActionPost[1]);
        const verb = uiActionPost[2];
        let ok = false;
        if (verb === "approve") ok = localUiBridge.approve(actionId);
        else if (verb === "cancel") ok = localUiBridge.cancel(actionId);
        else if (verb === "prepare") ok = localUiBridge.prepare(actionId);
        else {
          // Optional { minutes } body: how long the operator wants this specific job snoozed
          // before it's offered again. Falls back to PACKAGE_DEFER_DEFAULT_MINUTES (via
          // localUiBridge.takeDeferMinutes in the job runner) when omitted or invalid.
          let minutes = null;
          try {
            const raw = await readRequestBody(req);
            const p = raw ? JSON.parse(raw) : {};
            if (p && p.minutes != null && Number.isFinite(Number(p.minutes)) && Number(p.minutes) > 0) {
              minutes = Number(p.minutes);
            }
          } catch (_) {
            minutes = null;
          }
          ok = localUiBridge.defer(actionId, minutes);
        }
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
        const { result } = applyAppInventoryAndDropPm2Aliases(store, payload);
        return sendJson(res, 200, result);
      }

      if (url.pathname === "/v1/app/heartbeat") {
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const { result } = applyAppInventoryAndDropPm2Aliases(store, payload, { heartbeat: true });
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

  function clearSleepTimers() {
    if (wakeTimer) clearTimeout(wakeTimer);
    if (sleepStartTimer) clearTimeout(sleepStartTimer);
    if (sleepCheckTimer) clearInterval(sleepCheckTimer);
    wakeTimer = null;
    sleepStartTimer = null;
    sleepCheckTimer = null;
  }

  function clearSleepState() {
    clearSleepTimers();
    sleepState = null;
    sleepDeferred = false;
    try {
      sleepControl.clearWindow(sleepFile);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[sleep] failed to clear local window:", err && err.message ? err.message : err);
    }
  }

  function rememberSleep(next) {
    sleepState = next;
    try {
      sleepControl.saveWindow(sleepFile, next);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[sleep] failed to persist window:", err && err.message ? err.message : err);
    }
  }

  function stopDiscoveryLoops() {
    processDiscovery.stop();
    pm2Discovery.stop();
    stopLogUploadLoop();
  }

  function resumeActivity() {
    if (quietMode) return;
    processDiscovery.stop();
    pm2Discovery.stop();
    processDiscovery.start();
    pm2Discovery.start();
    startLogUploadLoop();
    pushInventoryTick().catch(() => {});
    pollAgentJobsTick().catch(() => {});
  }

  function leaveQuiet(reason) {
    const wasQuiet = quietMode;
    quietMode = false;
    if (wakeJitterTimer) clearTimeout(wakeJitterTimer);
    wakeJitterTimer = null;
    clearSleepState();
    // eslint-disable-next-line no-console
    console.log(`[sleep] resume reason=${reason}`);
    if (!wasQuiet) return;
    const jitter = reason === "until" || reason === "server" ? sleepControl.wakeJitterMs() : 0;
    wakeJitterTimer = setTimeout(() => {
      wakeJitterTimer = null;
      resumeActivity();
    }, jitter);
  }

  function armWakeTimer() {
    if (wakeTimer) clearTimeout(wakeTimer);
    wakeTimer = null;
    if (!sleepState) return;
    const fireAt = sleepControl.localDeadlineMs(sleepState.until, sleepState.skew_ms);
    if (!Number.isFinite(fireAt)) return;
    const delay = Math.max(0, fireAt - Date.now());
    wakeTimer = setTimeout(() => {
      wakeTimer = null;
      onLocalWake().catch((err) => {
        // eslint-disable-next-line no-console
        console.error("[sleep] local wake failed:", err && err.message ? err.message : err);
        if (quietMode) leaveQuiet("until");
      });
    }, delay);
  }

  function armStartTimer(fireAt) {
    if (sleepStartTimer) clearTimeout(sleepStartTimer);
    const delay = Math.max(0, fireAt - Date.now());
    sleepStartTimer = setTimeout(() => {
      sleepStartTimer = null;
      tryEnterQuiet();
    }, delay);
  }

  function ensureSleepCheckTimer() {
    if (sleepCheckTimer) return;
    sleepCheckTimer = setInterval(() => {
      postSleepCheck("check")
        .then((result) => {
          if (result === "wake" && quietMode) leaveQuiet("server");
        })
        .catch(() => {});
    }, sleepControl.SLEEP_CHECK_MS);
  }

  async function postSleepCheck(phase, retried) {
    if (!controlPlaneBaseUrl || !sleepState) return "skip";
    try {
      await ensureEnrolled();
      const body = await requestJson(
        "POST",
        `${controlPlaneBaseUrl}/api/v1/agents/${encodeURIComponent(agentId)}/sleep-check`,
        controlToken,
        { window_id: sleepState.window_id, phase },
        controlPlaneTimeoutMs,
      );
      if (body && body.control_token) controlToken = body.control_token;
      const interpreted = sleepControl.interpretSleepCheck(body);
      if (interpreted.kind === "sleep" && interpreted.directive) {
        const next = sleepControl.withSkew(interpreted.directive, interpreted.serverTime);
        if (next) {
          rememberSleep(next);
          if (quietMode) armWakeTimer();
        }
        return "sleep";
      }
      if (interpreted.kind === "wake") return "wake";
      return "keep";
    } catch (e) {
      const statusCode = e && e.statusCode ? Number(e.statusCode) : 0;
      if (statusCode === 401 && !retried) {
        controlToken = null;
        lastPushStatus.enrolled = false;
        return postSleepCheck(phase, true);
      }
      // eslint-disable-next-line no-console
      console.warn(
        "[sleep] check failed; keeping the local window:",
        e && e.message ? e.message : e,
      );
      return "unreachable";
    }
  }

  async function onLocalWake() {
    const result = await postSleepCheck("check");
    if (result === "sleep") return;
    if (quietMode) leaveQuiet(result === "unreachable" ? "until" : "server");
  }

  function enterQuiet() {
    if (quietMode || !sleepState) return;
    quietMode = true;
    sleepDeferred = false;
    if (sleepStartTimer) clearTimeout(sleepStartTimer);
    sleepStartTimer = null;
    stopDiscoveryLoops();
    // eslint-disable-next-line no-console
    console.log(`[sleep] lightweight until ${sleepState.until} window=${sleepState.window_id}`);
    armWakeTimer();
    ensureSleepCheckTimer();
    postSleepCheck("enter")
      .then((result) => {
        if (result === "wake") leaveQuiet("server");
      })
      .catch(() => {});
  }

  function tryEnterQuiet() {
    if (!sleepSupported() || !sleepState || quietMode) return;
    const startAt = sleepControl.localDeadlineMs(sleepState.starts_at, sleepState.skew_ms);
    const untilAt = sleepControl.localDeadlineMs(sleepState.until, sleepState.skew_ms);
    if (!Number.isFinite(untilAt) || untilAt <= Date.now()) {
      clearSleepState();
      return;
    }
    if (!Number.isFinite(startAt) || startAt > Date.now()) {
      if (Number.isFinite(startAt)) armStartTimer(startAt);
      return;
    }
    if (packageJobInFlight) {
      sleepDeferred = true;
      return;
    }
    enterQuiet();
  }

  function applyHeartbeatSleep(hbResp) {
    if (!sleepSupported()) {
      if (quietMode) leaveQuiet("server");
      else if (sleepState) clearSleepState();
      return;
    }
    if (!hbResp || !Object.prototype.hasOwnProperty.call(hbResp, "sleep")) return;
    if (!hbResp.sleep) {
      if (quietMode) leaveQuiet("server");
      else if (sleepState) clearSleepState();
      return;
    }
    const next = sleepControl.withSkew(hbResp.sleep, hbResp.server_time);
    if (!next) return;
    const unchanged = Boolean(
      sleepState &&
        sleepState.window_id === next.window_id &&
        sleepState.starts_at === next.starts_at &&
        sleepState.until === next.until,
    );
    rememberSleep(next);
    if (quietMode) {
      const startAt = sleepControl.localDeadlineMs(next.starts_at, next.skew_ms);
      if (Number.isFinite(startAt) && startAt > Date.now()) {
        // Wake or pause moved the window into the future. Resume now and wait for that start.
        quietMode = false;
        if (wakeTimer) clearTimeout(wakeTimer);
        wakeTimer = null;
        resumeActivity();
        armStartTimer(startAt);
        return;
      }
      armWakeTimer();
      return;
    }
    const startAt = sleepControl.localDeadlineMs(next.starts_at, next.skew_ms);
    if (Number.isFinite(startAt) && startAt <= Date.now()) {
      tryEnterQuiet();
      return;
    }
    if (!unchanged || !sleepStartTimer) {
      if (Number.isFinite(startAt)) armStartTimer(startAt);
    }
  }

  const savedSleep = sleepSupported() ? sleepControl.loadWindow(sleepFile) : null;
  if (!sleepSupported() && sleepControl.loadWindow(sleepFile)) clearSleepState();
  const savedUntilAt = savedSleep ? sleepControl.localDeadlineMs(savedSleep.until, savedSleep.skew_ms) : NaN;
  const savedStartAt = savedSleep ? sleepControl.localDeadlineMs(savedSleep.starts_at, savedSleep.skew_ms) : NaN;
  if (savedSleep && Number.isFinite(savedUntilAt) && savedUntilAt > Date.now() && Number.isFinite(savedStartAt) && savedStartAt <= Date.now()) {
    sleepState = savedSleep;
    quietMode = true;
  } else if (savedSleep && Number.isFinite(savedUntilAt) && savedUntilAt > Date.now()) {
    sleepState = savedSleep;
  } else if (savedSleep) {
    clearSleepState();
  }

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
  let cancelPollTimer = null;
  if (controlPlaneBaseUrl && config.CANCEL_POLL_MS > 0) {
    cancelPollTimer = setInterval(() => {
      pollCancelSignalTick().catch(() => {});
    }, config.CANCEL_POLL_MS);
  }
  serviceConfigStore.reload().catch(() => {});
  if (quietMode) {
    // Restart during a window must not resume probes, log upload, or a full heartbeat.
    // eslint-disable-next-line no-console
    console.log(`[sleep] resumed lightweight until ${sleepState.until} window=${sleepState.window_id}`);
    armWakeTimer();
    ensureSleepCheckTimer();
    pushInventoryTick().catch(() => {});
    postSleepCheck("enter")
      .then((result) => {
        if (result === "wake") leaveQuiet("server");
      })
      .catch(() => {});
  } else {
    processDiscovery.start();
    pm2Discovery.start();
    startLogUploadLoop();
    pushInventoryTick().catch(() => {});
    if (sleepState) tryEnterQuiet();
  }

  server.listen(port, host, () => {
    // eslint-disable-next-line no-console
    console.log(`agent-service listening on http://${host}:${port} (loopback only)`);
    // eslint-disable-next-line no-console
    console.log(`[agent-ui] open http://${host}:${port}/v1/ui/ when jobs use require_user_approval (API needs Bearer if AGENT_UI_BEARER_TOKEN is set)`);
    // eslint-disable-next-line no-console
    console.log(`agent-service pid=${process.pid}`);
    if (process.platform === "win32") {
      // eslint-disable-next-line no-console
      console.log(
        `[win32] probes: tasklist+statfs+reg.exe, no WMI/PowerShell on heartbeat; ` +
          `WINDOWS_PROBE_MIN_INTERVAL_MS=${config.WINDOWS_PROBE_MIN_INTERVAL_MS} ` +
          `WINDOWS_PROBE_DEBUG=${process.env.WINDOWS_PROBE_DEBUG || process.env.AGENT_WINDOWS_DEBUG || "off"} ` +
          `(powershell leftovers logged as [win32] snapshot powershell-count=…)`,
      );
    }
    // eslint-disable-next-line no-console
    //console.log(`[config] safe=${JSON.stringify(config.safe())}`);
    // eslint-disable-next-line no-console
    console.table(config.trace());
  });

  let shuttingDown = false;
  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(cleanupTimer);
    clearInterval(pushTimer);
    if (packageJobTimer) clearInterval(packageJobTimer);
    if (cancelPollTimer) clearInterval(cancelPollTimer);
    clearSleepTimers();
    if (wakeJitterTimer) clearTimeout(wakeJitterTimer);
    processDiscovery.stop();
    pm2Discovery.stop();
    if (logUploadTimer) clearInterval(logUploadTimer);
    if (logUploader.enabled() && !quietMode) {
      try {
        const outcome = await logUploadGate.flush();
        // eslint-disable-next-line no-console
        console.log(`[log-upload] shutdown flush ${outcome}`);
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error(
          "[log-upload] shutdown flush failed:",
          err && err.message ? err.message : err,
        );
      }
    }
    server.close(() => process.exit(0));
  }
  process.on("SIGINT", () => {
    shutdown().catch(() => process.exit(0));
  });
  process.on("SIGTERM", () => {
    shutdown().catch(() => process.exit(0));
  });
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e && e.message ? e.message : e);
  process.exit(1);
});

module.exports = { main };

