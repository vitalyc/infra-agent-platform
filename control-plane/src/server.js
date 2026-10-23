const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { S3Client, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand } = require("@aws-sdk/client-s3");
const { createAuthFacade } = require("@tgitech/cognito-auth");
const { createAuthIntegration } = require("./authIntegration");
let buildLogObjectKey;
let buildServiceLogsPrefix;
let instanceKeyHash;
let sanitizeRelPath;
try {
  // Repo-root version (dev)
  ({ buildLogObjectKey, buildServiceLogsPrefix, instanceKeyHash, sanitizeRelPath } = require(path.join(__dirname, "..", "..", "lib", "logs-s3.js")));
} catch {
  // Standalone deploy version (production)
  ({ buildLogObjectKey, buildServiceLogsPrefix, instanceKeyHash, sanitizeRelPath } = require("./logs-s3"));
}
const config = require("./config");
const { applyAgentDownloadBase } = require("./agentDownloadBase");
const commandsCatalog = require("./commandsCatalog");
const { resolvePm2ProcessName } = require(path.join(__dirname, "..", "..", "lib", "pm2-service-name.js"));
const { createCommandsCatalog } = require("./commandsCatalogStore");
const { createScriptUploadsStore, isSafeUploadId, slugPackageKey } = require("./scriptUploads");
const {
  createInstallatorVersionsStore,
  isSafeVersionName: isSafeInstallatorVersionName,
  isSafeObjectBasename: isSafeInstallatorObjectBasename,
} = require("./installatorVersionsStore");
const { createModelsStore, isSafeModelName } = require("./modelsStore");
const { createCatalogFilesStore } = require("./catalogFilesStore");
const portalModel = require("./portalModel");
const sleepWindows = require("./sleepWindows");
const sleepSchedules = require("./sleepSchedules");
const hostLookup = require("./hostLookup");
const { requestClientIpv4 } = require("./ipv4");
const { applyPackageCatalogFilter } = require("./packagesAudience");
const { parseCorsOrigins, applyCorsHeaders } = require("./cors");
const portalViews = require("./portalViews");
const metricEpisodes = require("./metricEpisodes");
const { getPlaneVersion } = require("./planeVersion");
const { createRequestLogger } = require("./requestLog");
const { isS3FilesApiPath, proxyS3FilesRequest } = require("./s3FilesProxy");
const { resolveLogViewIdentity } = require("./agentConsoleLogs");
const commandsPlatform = require(path.join(__dirname, "..", "..", "lib", "commands-platform.js"));

async function resolveCommandsCatalogContext(store, catalog, reqUrl) {
  const url = new URL(reqUrl, "http://localhost");
  const agentId = String(url.searchParams.get("agent_id") || "").trim() || null;
  let platform = String(url.searchParams.get("platform") || "").trim() || null;
  if (!platform && agentId) {
    const rec = store.agents.get(agentId);
    platform = commandsPlatform.platformFromHostFacts(rec && rec.host_facts ? rec.host_facts : null);
  }
  const platforms = await catalog.listAvailablePlatforms();
  return {
    agent_id: agentId,
    platform,
    platforms,
    commands_root: catalog.describeRoot(),
    commands_dir: catalog.describeDir(platform),
  };
}

async function listPackagesForContext(catalog, ctx) {
  if (ctx.platform) {
    return catalog.listPackagesForPlatform(ctx.platform);
  }
  const platforms = ctx.platforms.length ? ctx.platforms : commandsPlatform.KNOWN_PLATFORMS;
  const byKey = new Map();
  for (const p of platforms) {
    for (const pkg of await catalog.listPackagesForPlatform(p)) {
      byKey.set(pkg.package_key, pkg);
    }
  }
  return Array.from(byKey.values()).sort((a, b) => String(a.package_key).localeCompare(String(b.package_key)));
}

function readRequestBody(req, maxBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > maxBytes) reject(new Error("payload_too_large"));
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function readRequestBuffer(req, maxBytes = 25 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        reject(new Error("payload_too_large"));
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  const data = Buffer.from(JSON.stringify(obj), "utf8");
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", data.length);
  res.end(data);
}

function sendBytes(res, status, contentType, data) {
  res.statusCode = status;
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Length", data.length);
  res.end(data);
}

/** Pipe an AWS SDK v3 Body (async iterable / Node stream) to the HTTP response. */
function pipeS3BodyToResponse(res, obj) {
  res.statusCode = 200;
  res.setHeader("Content-Type", obj.contentType || "application/octet-stream");
  if (obj.contentLength != null && Number.isFinite(Number(obj.contentLength))) {
    res.setHeader("Content-Length", Number(obj.contentLength));
  }
  if (obj.etag) res.setHeader("ETag", `"${obj.etag}"`);
  const body = obj.body;
  if (!body) {
    res.end();
    return;
  }
  if (typeof body.pipe === "function") {
    body.on("error", () => {
      try {
        res.destroy();
      } catch {
        /* ignore */
      }
    });
    body.pipe(res);
    return;
  }
  (async () => {
    try {
      for await (const chunk of body) {
        if (!res.write(chunk)) {
          await new Promise((resolve) => res.once("drain", resolve));
        }
      }
      res.end();
    } catch {
      try {
        res.destroy();
      } catch {
        /* ignore */
      }
    }
  })();
}

function setNoStoreHeaders(res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  res.setHeader("Surrogate-Control", "no-store");
}

function getContentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".html") return "text/html; charset=utf-8";
  if (ext === ".css") return "text/css; charset=utf-8";
  if (ext === ".js") return "application/javascript; charset=utf-8";
  if (ext === ".json") return "application/json; charset=utf-8";
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".svg") return "image/svg+xml";
  if (ext === ".ico") return "image/x-icon";
  return "application/octet-stream";
}

function getBearerToken(req) {
  const auth = req.headers["authorization"];
  if (!auth) return null;
  const m = String(auth).match(/^Bearer\s+(.+)$/i);
  return m ? m[1] : null;
}

function timingSafeEqualString(a, b) {
  const left = Buffer.from(String(a || ""), "utf8");
  const right = Buffer.from(String(b || ""), "utf8");
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

/** True when Authorization Bearer matches a non-empty configured secret. */
function bearerMatchesSecret(req, secret) {
  if (typeof secret !== "string" || !secret.length) return false;
  const token = getBearerToken(req);
  if (!token) return false;
  return timingSafeEqualString(token, secret);
}

function parseCookies(req) {
  const raw = req.headers && req.headers.cookie ? String(req.headers.cookie) : "";
  const out = {};
  if (!raw) return out;
  const parts = raw.split(";");
  for (const p of parts) {
    const idx = p.indexOf("=");
    if (idx <= 0) continue;
    const key = p.slice(0, idx).trim();
    const val = p.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function appendSetCookie(res, cookieValue) {
  const existing = res.getHeader("Set-Cookie");
  if (!existing) {
    res.setHeader("Set-Cookie", [cookieValue]);
    return;
  }
  const arr = Array.isArray(existing) ? existing : [String(existing)];
  arr.push(cookieValue);
  res.setHeader("Set-Cookie", arr);
}

function cookieLine(name, value, opts) {
  const secure = opts && opts.secure ? "; Secure" : "";
  const maxAge = opts && typeof opts.maxAge === "number" ? `; Max-Age=${Math.max(0, Math.floor(opts.maxAge))}` : "";
  return `${name}=${encodeURIComponent(value || "")}; Path=/; HttpOnly; SameSite=Lax${secure}${maxAge}`;
}

function randomToken() {
  return crypto.randomBytes(24).toString("hex");
}

function pushBounded(arr, item, maxItems) {
  const out = Array.isArray(arr) ? arr : [];
  out.push(item);
  const max = Math.max(1, Number(maxItems || 1));
  while (out.length > max) out.shift();
  return out;
}

function tailTextLines(text, lineCount) {
  const s = String(text || "");
  const lines = s.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  if (lines.length <= lineCount) return lines.join("\n");
  return lines.slice(-lineCount).join("\n");
}

const JOB_HISTORY_CONSOLE_MAX_LOG_CHUNKS = 150;
const JOB_HISTORY_CONSOLE_MAX_CHUNK_CHARS = 4000;
/** "Defer" (operator postpone) requeue window: clamps whatever minutes value the agent sends. */
const DEFAULT_DEFER_MINUTES = 10;
const MAX_DEFER_MINUTES = 24 * 60;

const {
  normalizeJobProgress,
  assessJobStale,
  describeApprovalWait,
  JOB_ACTIVE_STATUSES,
  JOB_TERMINAL_STATUSES,
} = require("./jobProgress");

/** Concatenate streamed stdout/stderr chunks into one plain-text console log. */
function formatJobLogText(job) {
  const events = job && Array.isArray(job.log_events) ? job.log_events : [];
  return events
    .map((ev) => {
      if (!ev || ev.text == null) return "";
      const chunk = String(ev.text);
      if (ev.stream === "stderr" && chunk && !chunk.startsWith("[stderr]")) {
        return "[stderr] " + chunk;
      }
      return chunk;
    })
    .join("");
}

function jobLogEventChars(ev) {
  if (!ev) return 0;
  return (ev.text != null ? String(ev.text).length : 0) + (ev.chunk != null ? String(ev.chunk).length : 0);
}

function sumJobLogChars(events) {
  if (!Array.isArray(events)) return 0;
  let total = 0;
  for (const ev of events) total += jobLogEventChars(ev);
  return total;
}

function dedupeAgentIds(agentIds) {
  const seen = new Set();
  const out = [];
  for (const raw of agentIds || []) {
    const id = String(raw || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Fill `{agent_id}` (or a baked /agents/<id>/command-bundles/ path) for this host. */
function resolveArtifactUrlForAgent(urlStr, agentId) {
  let resolved = String(urlStr || "");
  if (!resolved) return resolved;
  const encoded = encodeURIComponent(agentId);
  if (resolved.includes("{agent_id}")) {
    return resolved.replace(/\{agent_id\}/g, encoded);
  }
  return resolved.replace(/(\/api\/v1\/agents\/)([^/]+)(\/command-bundles\/)/, `$1${encoded}$3`);
}

function rewritePackageArtifactForAgent(pkg, agentId) {
  if (!pkg || typeof pkg !== "object") return pkg;
  const artifact = pkg.artifact && typeof pkg.artifact === "object" ? { ...pkg.artifact } : null;
  if (!artifact) return pkg;
  if (artifact.url) artifact.url = resolveArtifactUrlForAgent(artifact.url, agentId);
  return { ...pkg, artifact };
}

/** Copy an artifact and point its /api/v1/ URL at the agent-facing API base. Does not mutate the job. */
function artifactForAgentDownload(artifact, baseUrl) {
  if (!artifact || typeof artifact !== "object" || !artifact.url || !baseUrl) return artifact;
  const url = applyAgentDownloadBase(artifact.url, baseUrl);
  if (url === artifact.url) return artifact;
  return { ...artifact, url };
}

/** Deep clone job for API / stdout; drops internal counters and structured log chunks. */
function publicJobSnapshot(job) {
  if (!job || !job.job_id) return null;
  try {
    // log_events are excluded from the clone rather than deleted after it: they are the bulk of a
    // job's bytes and are replaced by log_text below, so round-tripping them through
    // JSON.stringify/JSON.parse only to drop them dominated this call on job list endpoints.
    const { log_events: _logEvents, _logPreviewPrinted, _logChars, ...rest } = job;
    const o = JSON.parse(JSON.stringify(rest));
    o.log_text = formatJobLogText(job);
    const staleInfo = assessJobStale(job);
    o.stale = staleInfo.stale;
    o.stale_reason = staleInfo.stale_reason;
    o.approval_wait = describeApprovalWait(job);
    return o;
  } catch {
    return null;
  }
}

/** Snapshot for server console after a job reaches a terminal state (truncates log volume). */
function buildJobRunHistoryConsoleRecord(job) {
  const pub = publicJobSnapshot(job);
  if (!pub) return null;
  const full = pub.log_text != null ? String(pub.log_text) : "";
  const maxChars = JOB_HISTORY_CONSOLE_MAX_LOG_CHUNKS * JOB_HISTORY_CONSOLE_MAX_CHUNK_CHARS;
  if (full.length > maxChars) {
    pub.log_text = full.slice(-maxChars);
    pub.log_text_truncated_chars = full.length - maxChars;
  }
  return pub;
}

/** Job summary for host activity lists (drops log payload; keeps state timeline). */
function summarizeJobForHostPanel(job) {
  const o = publicJobSnapshot(job);
  if (!o) return null;
  const logCount = Array.isArray(job.log_events) ? job.log_events.length : 0;
  o.log_event_count = logCount;
  o.log_text = formatJobLogText(job);
  return o;
}

class Store {
  constructor(opts) {
    const o = opts || {};
    this.deadTimeoutMs = Number(o.deadTimeoutMs || 90 * 1000);
    this.cleanupTimeoutMs = Number(o.cleanupTimeoutMs || 10 * 60 * 1000);
    this.metricCpuThreshold = Number(o.metricCpuThreshold ?? metricEpisodes.CPU_OPEN_THRESHOLD);
    this.metricMemThreshold = Number(o.metricMemThreshold ?? metricEpisodes.MEM_OPEN_THRESHOLD);
    this.stateFile = o.stateFile || null;
    this.flushIntervalMs = Number(o.flushIntervalMs || 5000);
    this.agents = new Map(); // agent_id -> agent record
    this.controlTokenTtlSeconds = Math.max(30, Number(o.controlTokenTtlSeconds || 900));
    this.controlTokenRotateBeforeSeconds = Math.max(5, Number(o.controlTokenRotateBeforeSeconds || 120));
    this.tokens = new Map(); // token -> { agent_id, expires_at }
    this.serverLogUploadEvents = [];
    this.logUploadEventsMax = Number(o.logUploadEventsMax || 500);
    this.serverLogLines = [];
    this.serverLogMaxLines = Number(o.serverLogMaxLines || 2000);
    this.jobs = new Map();
    this.jobSeq = 1;
    this.batchSeq = 1;
    this.jobRetentionMax = Math.max(0, Number(o.jobRetentionMax ?? 500));
    this.jobRetentionMs = Math.max(0, Number(o.jobRetentionMs ?? 7 * 24 * 60 * 60 * 1000));
    this.jobLogMaxChars = Math.max(0, Number(o.jobLogMaxChars ?? 600_000));
    this.agentApiBaseUrl = String(o.agentApiBaseUrl || "").trim().replace(/\/+$/, "");
    this.uiViews = [];
    this.sleepWindows = new Map();
    this.sleepSeq = 1;
    this.sleepBatchSeq = 1;
    this.sleepSchedules = new Map();
    this.sleepHolds = new Map();
    this.sleepAcks = new Map();
    this.sleepScheduleSeq = 1;
    this.dirty = false;
    this._flushing = false;
  }

  _serviceKey(serviceType, instanceKey) {
    return `${String(serviceType || "").toLowerCase()}::${String(instanceKey || "").toLowerCase()}`;
  }

  _normalizeLinks(links) {
    if (!Array.isArray(links)) return [];
    return links
      .map((lnk) => ({
        label: lnk && lnk.label != null ? String(lnk.label).trim() : "",
        url: lnk && lnk.url != null ? String(lnk.url).trim() : "",
      }))
      .filter((lnk) => lnk.url);
  }

  _mergeLinks(agentLinks, existingLinks) {
    const merged = [];
    const seen = new Set();
    const pushUnique = (lnk) => {
      const key = `${String(lnk.url || "").toLowerCase()}::${String(lnk.label || "").toLowerCase()}`;
      if (!lnk.url || seen.has(key)) return;
      seen.add(key);
      merged.push(lnk);
    };
    this._normalizeLinks(agentLinks).forEach(pushUnique);
    this._normalizeLinks(existingLinks).forEach(pushUnique);
    return merged;
  }

  markDirty() {
    this.dirty = true;
  }

  loadFromDisk() {
    if (!this.stateFile) return;
    if (!fs.existsSync(this.stateFile)) return;
    const raw = fs.readFileSync(this.stateFile, "utf8");
    if (!raw.trim()) return;
    const data = JSON.parse(raw);
    const agents = Array.isArray(data.agents) ? data.agents : [];
    this.agents = new Map();
    this.tokens = new Map();
    for (const rec of agents) {
      if (!rec || !rec.agent_id) continue;
      rec.tags = rec.tags && typeof rec.tags === "object" ? rec.tags : {};
      rec.service_instances = Array.isArray(rec.service_instances) ? rec.service_instances : [];
      rec.log_upload_events = Array.isArray(rec.log_upload_events) ? rec.log_upload_events : [];
      this.agents.set(rec.agent_id, rec);
      if (rec.control_token) {
        const expiresAt = rec.control_token_expires_at || null;
        this.tokens.set(rec.control_token, {
          agent_id: rec.agent_id,
          expires_at: expiresAt,
        });
      }
    }
    this.jobs = new Map();
    const jobs = Array.isArray(data.jobs) ? data.jobs : [];
    for (const j of jobs) {
      if (!j || !j.job_id) continue;
      this.jobs.set(j.job_id, this._normalizeJobRecord(j));
    }
    let maxSeq = Number.isFinite(Number(data.job_seq)) ? Number(data.job_seq) : 1;
    for (const j of this.jobs.values()) {
      const m = String(j.job_id || "").match(/^job-(\d+)$/);
      if (m) maxSeq = Math.max(maxSeq, Number(m[1]) + 1);
    }
    this.jobSeq = Math.max(1, maxSeq);
    let maxBatchSeq = Number.isFinite(Number(data.batch_seq)) ? Number(data.batch_seq) : 1;
    for (const j of this.jobs.values()) {
      const m = String(j.batch_id || "").match(/^batch-(\d+)$/);
      if (m) maxBatchSeq = Math.max(maxBatchSeq, Number(m[1]) + 1);
    }
    this.batchSeq = Math.max(1, maxBatchSeq);
    this.uiViews = Array.isArray(data.ui_views) ? data.ui_views : [];
    const loadedSleep = sleepWindows.loadState(data);
    this.sleepWindows = new Map(loadedSleep.windows.map((w) => [w.window_id, w]));
    this.sleepSeq = loadedSleep.sleepSeq;
    this.sleepBatchSeq = loadedSleep.sleepBatchSeq;
    const loadedSchedules = sleepSchedules.loadState(data);
    this.sleepSchedules = new Map(loadedSchedules.schedules.map((row) => [row.schedule_id, row]));
    this.sleepHolds = new Map(loadedSchedules.holds.map((row) => [row.agent_id, row.until]));
    this.sleepAcks = new Map(loadedSchedules.acks.map((row) => [row.agent_id, row]));
    this.sleepScheduleSeq = loadedSchedules.scheduleSeq;
    this.dirty = false;
  }

  _normalizeJobRecord(j) {
    const out = { ...j };
    out.target_agent_ids = Array.isArray(out.target_agent_ids) ? out.target_agent_ids.map(String) : [];
    out.batch_id = out.batch_id != null && String(out.batch_id).trim() ? String(out.batch_id).trim() : null;
    out.log_events = Array.isArray(out.log_events) ? out.log_events : [];
    out.state_events = Array.isArray(out.state_events) ? out.state_events : [];
    if (!out.created_at) out.created_at = new Date().toISOString();
    if (!out.status) out.status = "queued";
    // A state file written before the log budget existed can carry unbounded log_events.
    out._logChars = sumJobLogChars(out.log_events);
    this._trimJobLogEvents(out);
    return out;
  }

  /**
   * Evict aged-out terminal jobs. Active jobs are never dropped: an agent may still be executing one
   * and will post state/log/result against its job_id, and getAssignmentsForAgent has to keep
   * reporting it. Terminal jobs are ordered oldest-first, so the loop can stop at the first keeper.
   */
  pruneJobs(nowMs = Date.now()) {
    if (!this.jobRetentionMax && !this.jobRetentionMs) return 0;
    const finishedAt = (job) => Date.parse(job.result_at || job.updated_at || job.created_at || "") || 0;
    const terminal = [];
    for (const job of this.jobs.values()) {
      if (JOB_TERMINAL_STATUSES.has(String(job.status || ""))) terminal.push(job);
    }
    if (!terminal.length) return 0;
    terminal.sort((a, b) => finishedAt(a) - finishedAt(b));

    const cutoffMs = this.jobRetentionMs > 0 ? nowMs - this.jobRetentionMs : null;
    let evicted = 0;
    for (const job of terminal) {
      const at = finishedAt(job);
      const tooOld = cutoffMs != null && at > 0 && at < cutoffMs;
      const overCapacity = this.jobRetentionMax > 0 && this.jobs.size > this.jobRetentionMax;
      if (!tooOld && !overCapacity) break;
      this.jobs.delete(job.job_id);
      evicted += 1;
    }
    if (evicted) {
      this.markDirty();
      // eslint-disable-next-line no-console
      console.log(`[jobs] pruned ${evicted} terminal job(s); ${this.jobs.size} retained`);
    }
    return evicted;
  }

  _nextJobId() {
    const id = `job-${this.jobSeq}`;
    this.jobSeq += 1;
    return id;
  }

  _nextBatchId() {
    const id = `batch-${this.batchSeq}`;
    this.batchSeq += 1;
    return id;
  }

  _jobCreateResponse(jobs, batchId) {
    const jobIds = jobs.map((j) => j.job_id);
    return {
      job_id: jobIds[0],
      job_ids: jobIds,
      ...(batchId ? { batch_id: batchId } : {}),
      per_target: jobs.map((job) => ({
        agent_id: job.target_agent_ids[0],
        job_id: job.job_id,
        status: job.status || "queued",
      })),
    };
  }

  createPackageCommandJob(payload) {
    const type = String(payload.type || "").trim();
    if (type !== "package_command") throw new Error("invalid_job_type");
    const targets = payload.targets && typeof payload.targets === "object" ? payload.targets : {};
    const agentIds = dedupeAgentIds(Array.isArray(targets.agent_ids) ? targets.agent_ids : []);
    if (!agentIds.length) throw new Error("agent_ids_required");
    const commandRef = String(payload.command_ref || "").trim();
    if (!commandRef) throw new Error("command_ref_required");
    const pkg = payload.package && typeof payload.package === "object" ? payload.package : {};
    const artifact = pkg.artifact && typeof pkg.artifact === "object" ? pkg.artifact : {};
    const entry = payload.entry && typeof payload.entry === "object" ? payload.entry : {};
    const artifactKind = String(artifact.kind || "zip").trim() || "zip";
    const isS3Tree = artifactKind === "s3_tree";
    if (!artifact.url) throw new Error("package_artifact_required");
    if (!isS3Tree && !artifact.sha256) throw new Error("package_artifact_required");
    if (!entry.relative_path) throw new Error("entry_relative_path_required");
    const policy = payload.policy && typeof payload.policy === "object" ? payload.policy : {};
    const nowIso = new Date().toISOString();
    const batchId = agentIds.length > 1 ? this._nextBatchId() : null;
    const created = [];
    for (const agentId of agentIds) {
      const jobId = this._nextJobId();
      const job = this._normalizeJobRecord({
        job_id: jobId,
        type: "package_command",
        status: "queued",
        command_ref: commandRef,
        package_key: String(pkg.package_key || "").trim() || null,
        package_version: String(payload.package_version || pkg.package_version || "").trim() || null,
        package: {
          package_key: String(pkg.package_key || "").trim() || null,
          package_version: String(pkg.package_version || "").trim() || null,
          artifact: {
            kind: artifactKind,
            url: resolveArtifactUrlForAgent(String(artifact.url), agentId),
            sha256: artifact.sha256 ? String(artifact.sha256).toLowerCase().trim() : null,
            size_bytes: artifact.size_bytes != null ? Number(artifact.size_bytes) : null,
            source: artifact.source != null ? String(artifact.source).trim() || null : null,
            name: artifact.name != null ? String(artifact.name).trim() || null : null,
          },
        },
        entry: {
          relative_path: String(entry.relative_path).replace(/\\/g, "/"),
          argv_extra: Array.isArray(entry.argv_extra) ? entry.argv_extra.map(String) : [],
          kind: String(entry.kind || "exe"),
        },
        policy: {
          require_user_approval: Boolean(policy.require_user_approval),
          materialize_before_user_approval: Boolean(policy.materialize_before_user_approval),
          user_approval_timeout_seconds:
            policy.user_approval_timeout_seconds != null ? Number(policy.user_approval_timeout_seconds) : 600,
          user_approval_auto_accept_on_timeout: policy.user_approval_auto_accept_on_timeout !== false,
          user_approval_prompt:
            policy.user_approval_prompt && typeof policy.user_approval_prompt === "object"
              ? {
                  title:
                    policy.user_approval_prompt.title != null
                      ? String(policy.user_approval_prompt.title).trim() || null
                      : null,
                  description:
                    policy.user_approval_prompt.description != null
                      ? String(policy.user_approval_prompt.description).trim() || null
                      : null,
                }
              : null,
        },
        timeout_seconds: payload.timeout_seconds != null ? Number(payload.timeout_seconds) : 7200,
        disruptive: Boolean(payload.disruptive),
        target_agent_ids: [agentId],
        ...(batchId ? { batch_id: batchId } : {}),
        created_at: nowIso,
        updated_at: nowIso,
      });
      this.jobs.set(jobId, job);
      created.push(job);
    }
    this.markDirty();
    // eslint-disable-next-line no-console
    console.log(
      `[jobs] created ${created.map((j) => j.job_id).join(",")} package_command targets=${agentIds.join(",")} ref=${commandRef}${batchId ? ` batch=${batchId}` : ""}`,
    );
    return this._jobCreateResponse(created, batchId);
  }

  createPm2ServiceActionJob(payload) {
    const type = String(payload.type || "").trim();
    if (type !== "pm2_service_action") throw new Error("invalid_job_type");
    const action = String(payload.action || "").trim().toLowerCase();
    if (action !== "restart" && action !== "stop") throw new Error("invalid_pm2_action");
    const targets = payload.targets && typeof payload.targets === "object" ? payload.targets : {};
    const agentIds = dedupeAgentIds(Array.isArray(targets.agent_ids) ? targets.agent_ids : []);
    if (agentIds.length !== 1) throw new Error("pm2_service_action_single_agent_required");
    const scope = payload.scope && typeof payload.scope === "object" ? payload.scope : {};
    const serviceType = String(scope.service_type || "").trim();
    const instanceKey = String(scope.instance_key || "").trim();
    if (!serviceType || !instanceKey) throw new Error("service_scope_required");
    const agentId = agentIds[0];
    const svc = this.getServiceInstance(agentId, serviceType, instanceKey);
    if (!svc) throw new Error("unknown_service_instance");
    if (svc.status === "dead") throw new Error("service_not_live");
    if (action === "stop" && svc.status !== "live") throw new Error("service_not_live");
    const pm2Name = resolvePm2ProcessName(svc);
    if (!pm2Name) throw new Error("pm2_name_unresolved");
    const jobId = this._nextJobId();
    const job = this._normalizeJobRecord({
      job_id: jobId,
      type: "pm2_service_action",
      status: "queued",
      action,
      command_ref: `pm2/${action}`,
      pm2_name: pm2Name,
      scope: { service_type: serviceType, instance_key: instanceKey },
      timeout_seconds: payload.timeout_seconds != null ? Number(payload.timeout_seconds) : 120,
      disruptive: action === "stop",
      target_agent_ids: agentIds,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    this.jobs.set(jobId, job);
    this.markDirty();
    // eslint-disable-next-line no-console
    console.log(`[jobs] created ${jobId} pm2_service_action agent=${agentId} action=${action} pm2=${pm2Name} service=${serviceType}`);
    return this._jobCreateResponse([job], null);
  }

  createServiceConfigUpdateJob(payload) {
    const type = String(payload.type || "").trim();
    if (type !== "service_config_update") throw new Error("invalid_job_type");
    const targets = payload.targets && typeof payload.targets === "object" ? payload.targets : {};
    const agentIds = dedupeAgentIds(Array.isArray(targets.agent_ids) ? targets.agent_ids : []);
    if (agentIds.length !== 1) throw new Error("service_config_update_single_agent_required");
    const scope = payload.scope && typeof payload.scope === "object" ? payload.scope : {};
    const serviceType = String(scope.service_type || payload.service_type || "").trim();
    const instanceKey = String(scope.instance_key || payload.instance_key || "").trim();
    if (!serviceType || !instanceKey) throw new Error("service_scope_required");
    const agentId = agentIds[0];
    const svc = this.getServiceInstance(agentId, serviceType, instanceKey);
    if (!svc) throw new Error("unknown_service_instance");

    const rawConfig = payload.config && typeof payload.config === "object" ? payload.config : payload;
    const logTargets = [];
    if (Array.isArray(rawConfig.log_targets)) {
      for (const t of rawConfig.log_targets) {
        if (!t) continue;
        if (typeof t === "string") {
          const value = String(t).trim();
          if (value) logTargets.push({ kind: "file_glob", value });
          continue;
        }
        if (typeof t === "object") {
          const kind = String(t.kind || "file_glob").trim();
          const value = String(t.value || "").trim();
          if (value) logTargets.push({ kind, value });
        }
      }
    }
    const links = [];
    if (Array.isArray(rawConfig.links)) {
      for (const lnk of rawConfig.links) {
        if (!lnk || typeof lnk !== "object") continue;
        const label = String(lnk.label || "").trim();
        const url = String(lnk.url || "").trim();
        if (url) links.push({ label, url });
      }
    }

    const config = {
      environment: rawConfig.environment != null ? String(rawConfig.environment).trim() : "",
      product: rawConfig.product != null ? String(rawConfig.product).trim() : "",
      client: rawConfig.client != null ? String(rawConfig.client).trim() : "",
      log_targets: logTargets,
      links,
      updated_by: payload.updated_by != null ? String(payload.updated_by).trim() : "portal",
    };

    const jobId = this._nextJobId();
    const job = this._normalizeJobRecord({
      job_id: jobId,
      type: "service_config_update",
      status: "queued",
      command_ref: "service/config_update",
      scope: { service_type: serviceType, instance_key: instanceKey },
      config,
      timeout_seconds: payload.timeout_seconds != null ? Number(payload.timeout_seconds) : 120,
      disruptive: false,
      target_agent_ids: agentIds,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    this.jobs.set(jobId, job);
    this.markDirty();
    // eslint-disable-next-line no-console
    console.log(`[jobs] created ${jobId} service_config_update agent=${agentId} service=${serviceType}`);
    return this._jobCreateResponse([job], null);
  }

  createInjectoRecipeJob(payload) {
    const type = String(payload.type || "").trim();
    if (type !== "injecto_recipe") throw new Error("invalid_job_type");
    const targets = payload.targets && typeof payload.targets === "object" ? payload.targets : {};
    const agentIds = dedupeAgentIds(Array.isArray(targets.agent_ids) ? targets.agent_ids : []);
    if (!agentIds.length) throw new Error("agent_ids_required");
    const stepsIn = Array.isArray(payload.steps) ? payload.steps : [];
    if (!stepsIn.length) throw new Error("steps_required");
    const steps = stepsIn.map((s, idx) => {
      const op = String((s && s.op) || "").trim();
      if (op !== "package_command" && op !== "registry_set") {
        throw new Error(`invalid_step_op:${op || "empty"}`);
      }
      const base = {
        id: String((s && s.id) || `step-${idx}`),
        op,
        enabled: s && s.enabled === false ? false : true,
      };
      if (op === "package_command") {
        const pkg = s.package && typeof s.package === "object" ? s.package : {};
        const artifact = pkg.artifact && typeof pkg.artifact === "object" ? pkg.artifact : {};
        const entry = s.entry && typeof s.entry === "object" ? s.entry : {};
        const artifactKind = String(artifact.kind || "zip").trim() || "zip";
        const isS3Tree = artifactKind === "s3_tree";
        if (!artifact.url) throw new Error(`step_artifact_required:${base.id}`);
        if (!isS3Tree && !artifact.sha256) throw new Error(`step_artifact_required:${base.id}`);
        const runEntry = entry.run === false ? false : true;
        const relativePath = String(entry.relative_path || "").replace(/\\/g, "/").trim();
        if (runEntry && !relativePath) throw new Error(`step_entry_required:${base.id}`);
        return {
          ...base,
          command_ref: String(s.command_ref || "").trim() || null,
          package: {
            package_key: String(pkg.package_key || "").trim() || null,
            package_version: String(pkg.package_version || "").trim() || null,
            artifact: {
              kind: artifactKind,
              url: String(artifact.url),
              sha256: artifact.sha256 ? String(artifact.sha256).toLowerCase().trim() : null,
              size_bytes: artifact.size_bytes != null ? Number(artifact.size_bytes) : null,
              source: artifact.source != null ? String(artifact.source).trim() || null : null,
              name: artifact.name != null ? String(artifact.name).trim() || null : null,
            },
          },
          entry: {
            relative_path: relativePath || ".",
            argv_extra: Array.isArray(entry.argv_extra)
              ? entry.argv_extra.map(String)
              : Array.isArray(s.argv_extra)
                ? s.argv_extra.map(String)
                : [],
            kind: String(entry.kind || (runEntry ? "exe" : "download_only")),
            run: runEntry,
          },
          timeout_seconds: s.timeout_seconds != null ? Number(s.timeout_seconds) : null,
        };
      }
      return {
        ...base,
        hive: String(s.hive || "hkcu_injecto"),
        values: s.values && typeof s.values === "object" ? { ...s.values } : {},
        timeout_seconds: s.timeout_seconds != null ? Number(s.timeout_seconds) : null,
      };
    });
    const policy = payload.policy && typeof payload.policy === "object" ? payload.policy : {};
    const nowIso = new Date().toISOString();
    const batchId = agentIds.length > 1 ? this._nextBatchId() : null;
    const created = [];
    for (const agentId of agentIds) {
      const jobId = this._nextJobId();
      const hostSteps = steps.map((s) => {
        if (s.op !== "package_command") {
          return { ...s, values: s.values && typeof s.values === "object" ? { ...s.values } : {} };
        }
        return {
          ...s,
          package: rewritePackageArtifactForAgent(s.package, agentId),
        };
      });
      const job = this._normalizeJobRecord({
        job_id: jobId,
        type: "injecto_recipe",
        status: "queued",
        command_ref: String(payload.command_ref || "injecto_recipe").trim() || "injecto_recipe",
        steps: hostSteps,
        recipe_name: payload.recipe_name != null ? String(payload.recipe_name).trim() || null : null,
        policy: {
          require_user_approval: policy.require_user_approval !== false,
          user_approval_timeout_seconds:
            policy.user_approval_timeout_seconds != null ? Number(policy.user_approval_timeout_seconds) : 600,
          user_approval_auto_accept_on_timeout: policy.user_approval_auto_accept_on_timeout !== false,
          user_approval_prompt:
            policy.user_approval_prompt && typeof policy.user_approval_prompt === "object"
              ? {
                  title:
                    policy.user_approval_prompt.title != null
                      ? String(policy.user_approval_prompt.title).trim() || null
                      : null,
                  description:
                    policy.user_approval_prompt.description != null
                      ? String(policy.user_approval_prompt.description).trim() || null
                      : null,
                }
              : {
                  title: "Injecto install recipe",
                  description: `Run ${hostSteps.filter((s) => s.enabled !== false).length} install step(s) on this host.`,
                },
        },
        timeout_seconds: payload.timeout_seconds != null ? Number(payload.timeout_seconds) : 7200,
        disruptive: payload.disruptive !== false,
        target_agent_ids: [agentId],
        ...(batchId ? { batch_id: batchId } : {}),
        created_at: nowIso,
        updated_at: nowIso,
      });
      this.jobs.set(jobId, job);
      created.push(job);
    }
    this.markDirty();
    // eslint-disable-next-line no-console
    console.log(
      `[jobs] created ${created.map((j) => j.job_id).join(",")} injecto_recipe targets=${agentIds.join(",")} steps=${steps.length}${batchId ? ` batch=${batchId}` : ""}`,
    );
    return this._jobCreateResponse(created, batchId);
  }

  createJob(payload) {
    const type = String(payload.type || "").trim();
    if (type === "package_command") return this.createPackageCommandJob(payload);
    if (type === "pm2_service_action") return this.createPm2ServiceActionJob(payload);
    if (type === "service_config_update") return this.createServiceConfigUpdateJob(payload);
    if (type === "injecto_recipe") return this.createInjectoRecipeJob(payload);
    throw new Error("invalid_job_type");
  }

  getJob(jobId) {
    return this.jobs.get(jobId) || null;
  }

  getJobsListForDebug(limit = 50) {
    const lim = Math.max(1, Number(limit || 50));
    return Array.from(this.jobs.values())
      .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
      .slice(0, lim);
  }

  getJobsForAgent(agentId, limit = 50) {
    const lim = Math.max(1, Number(limit || 50));
    const id = String(agentId || "").trim();
    if (!id) return [];
    const out = [];
    for (const job of this.jobs.values()) {
      if (!job.target_agent_ids || !job.target_agent_ids.includes(id)) continue;
      out.push(job);
    }
    return out
      .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
      .slice(0, lim);
  }

  getAssignmentsForAgent(agentId) {
    const out = [];
    const cancelledJobIds = [];
    const activeJobPids = [];
    const deferredJobs = [];
    const cursor = String(this.jobs.size);
    const nowMs = Date.now();
    this.expireSleepWindows(nowMs);
    const suppressPending = sleepWindows.blocksJobs(this.effectiveSleepWindow(agentId, nowMs), nowMs);
    for (const job of this.jobs.values()) {
      if (!job.target_agent_ids || !job.target_agent_ids.includes(agentId)) continue;
      if (job.status === "queued") {
        // A sleep window holds the queue until it ends. The in-flight job, if any, is not queued.
        if (suppressPending) continue;
        // A deferred job is re-queued (status "queued") rather than left terminal, but must not
        // be re-offered to the operator until its snooze has actually elapsed.
        if (job.retry_after) {
          const retryMs = Date.parse(job.retry_after);
          if (Number.isFinite(retryMs) && retryMs > nowMs) {
            // Surfaced (read-only-ish) so agent-ui can show "deferred, retrying in Xm" locally and
            // offer its own "Run now" — otherwise a snoozed job is invisible to the very operator
            // who deferred it until the timer elapses on its own.
            deferredJobs.push({
              job_id: job.job_id,
              command_ref: job.command_ref || null,
              package_key: job.package && job.package.package_key ? job.package.package_key : null,
              disruptive: Boolean(job.disruptive),
              retry_after: job.retry_after,
              defer_count: job.defer_count || 0,
            });
            continue;
          }
        }
        out.push(this._jobToAssignment(job));
        continue;
      }
      // Jobs already delivered to this agent (awaiting_user/downloading/running) that an
      // operator has asked to cancel: surfaced here so the agent's cancel-poll (not gated by
      // packageJobInFlight, unlike the normal assignment poll) can pick it up mid-execution.
      if (job.cancel_requested_at && JOB_ACTIVE_STATUSES.has(job.status)) {
        cancelledJobIds.push(job.job_id);
      } else if (
        // awaiting_user/queued cancels finalize immediately (no process to kill). Keep them
        // visible briefly so a still-live approval waiter can race cancelSignal and exit.
        job.cancel_immediate &&
        job.cancel_requested_at &&
        job.status === "cancelled"
      ) {
        const cancelMs = Date.parse(job.cancel_requested_at);
        if (Number.isFinite(cancelMs) && Date.now() - cancelMs < 15 * 60 * 1000) {
          cancelledJobIds.push(job.job_id);
        }
      }
      // Last known OS pid for any active job of this agent's, regardless of cancel state. An
      // agent that restarts mid-job loses all in-memory tracking of it (no runner instance, no
      // cancelCheckTimer/livenessTimer running anymore) — control-plane would otherwise show that
      // job as running/cancelling forever with nobody left to ever post a terminal result. The
      // agent uses this to recognize "a job I'm not currently tracking, but control-plane still
      // thinks is mine and active" and check for itself whether the pid is still alive.
      if (
        JOB_ACTIVE_STATUSES.has(job.status) &&
        job.progress &&
        typeof job.progress === "object" &&
        job.progress.pid != null
      ) {
        activeJobPids.push({ job_id: job.job_id, pid: job.progress.pid });
      }
    }
    return {
      cursor,
      pending_jobs: out,
      cancelled_job_ids: cancelledJobIds,
      active_job_pids: activeJobPids,
      deferred_jobs: deferredJobs,
    };
  }

  _jobToAssignment(job) {
    const base = {
      job_id: job.job_id,
      type: job.type,
      created_at: job.created_at,
      command_ref: job.command_ref,
      timeout_seconds: job.timeout_seconds,
      disruptive: job.disruptive,
    };
    if (job.type === "package_command") {
      const pkg = job.package && typeof job.package === "object" ? { ...job.package } : job.package;
      if (pkg && pkg.artifact) pkg.artifact = artifactForAgentDownload(pkg.artifact, this.agentApiBaseUrl);
      return {
        ...base,
        package: pkg,
        entry: job.entry,
        policy: job.policy,
      };
    }
    if (job.type === "pm2_service_action") {
      return {
        ...base,
        action: job.action,
        pm2_name: job.pm2_name,
        scope: job.scope,
      };
    }
    if (job.type === "service_config_update") {
      return {
        ...base,
        scope: job.scope,
        config: job.config,
      };
    }
    if (job.type === "injecto_recipe") {
      const steps = Array.isArray(job.steps)
        ? job.steps.map((step) => {
            if (!step || !step.package || typeof step.package !== "object" || !step.package.artifact) return step;
            const artifact = artifactForAgentDownload(step.package.artifact, this.agentApiBaseUrl);
            if (artifact === step.package.artifact) return step;
            return { ...step, package: { ...step.package, artifact } };
          })
        : job.steps;
      return {
        ...base,
        steps,
        recipe_name: job.recipe_name || null,
        policy: job.policy,
      };
    }
    return base;
  }

  _assertJobAgent(jobId, agentId) {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error("unknown_job");
    if (!job.target_agent_ids || !job.target_agent_ids.includes(agentId)) throw new Error("job_agent_mismatch");
    return job;
  }

  appendJobState(jobId, agentId, state, detail, ts) {
    const job = this._assertJobAgent(jobId, agentId);
    const st = String(state || "").trim();
    const terminal = new Set(["succeeded", "failed", "user_rejected", "cancelled", "deferred"]);
    if (terminal.has(job.status)) throw new Error("job_already_terminal");
    const allowed = new Set(["queued", "awaiting_user", "downloading", "running"]);
    if (!allowed.has(st)) throw new Error("invalid_state");
    const nowIso = ts || new Date().toISOString();
    job.state_events.push({ at: nowIso, state: st, detail: detail && typeof detail === "object" ? detail : {} });
    job.status = st;
    job.updated_at = nowIso;
    this.markDirty();
    // eslint-disable-next-line no-console
    console.log(`[jobs] ${jobId} agent=${agentId} state=${st}`);
    return { ok: true };
  }

  /**
   * Drop oldest console chunks until the job is within both the event-count and character budgets.
   * The character budget is the one that matters for memory: 2000 events of streamed output can be
   * anything from a few KB to tens of MB, and every one of those bytes is resident and re-serialized
   * into the state file on each flush.
   */
  _trimJobLogEvents(job) {
    const events = job.log_events;
    if (!Array.isArray(events)) return;
    const maxEvents = 2000;
    let dropped = 0;
    while (events.length > maxEvents) {
      job._logChars -= jobLogEventChars(events.shift());
      dropped += 1;
    }
    // Keep at least one event so a single oversized chunk still shows something.
    while (this.jobLogMaxChars > 0 && events.length > 1 && job._logChars > this.jobLogMaxChars) {
      job._logChars -= jobLogEventChars(events.shift());
      dropped += 1;
    }
    if (dropped) job.log_events_dropped = (job.log_events_dropped || 0) + dropped;
  }

  appendJobLog(jobId, agentId, payload) {
    const job = this._assertJobAgent(jobId, agentId);
    const terminal = new Set(["succeeded", "failed", "user_rejected", "cancelled", "deferred"]);
    if (terminal.has(job.status)) throw new Error("job_already_terminal");
    const ev = {
      at: payload.ts || new Date().toISOString(),
      stream: String(payload.stream || "stdout"),
      seq: payload.seq != null ? Number(payload.seq) : null,
      encoding: String(payload.encoding || "utf8"),
      text: payload.text != null ? String(payload.text) : null,
      chunk: payload.chunk != null ? String(payload.chunk) : null,
    };
    job.log_events.push(ev);
    job._logChars = (typeof job._logChars === "number" ? job._logChars : 0) + jobLogEventChars(ev);
    this._trimJobLogEvents(job);
    const nowIso = new Date().toISOString();
    job.updated_at = nowIso;
    job.last_log_at = nowIso;
    if (typeof job._logPreviewPrinted !== "number") job._logPreviewPrinted = 0;
    if (job._logPreviewPrinted < 15) {
      job._logPreviewPrinted += 1;
      const oneLine = (ev.text || "").replace(/\r?\n/g, "\\n").replace(/\s+/g, " ").trim().slice(0, 180);
      // eslint-disable-next-line no-console
      console.log(
        `[jobs] ${jobId} agent=${agentId} ${ev.stream} seq=${ev.seq} ${oneLine || (ev.chunk ? "[base64 chunk]" : "")}`,
      );
    }
    this.markDirty();
    return { ok: true };
  }

  /**
   * Transfer/execution progress for a running job.
   *
   * Deliberately last-write-wins on a single `job.progress` field: progress arrives every few
   * seconds and the whole state file is rewritten on flush, so appending it to a timeline would
   * grow the store without bound. Does not touch `job.status` or `last_log_at` — a progress ping
   * is not log activity, and staleness is judged from `progress.at` (see assessJobStale).
   */
  setJobProgress(jobId, agentId, payload) {
    const job = this._assertJobAgent(jobId, agentId);
    const terminal = new Set(["succeeded", "failed", "user_rejected", "cancelled", "deferred"]);
    if (terminal.has(job.status)) throw new Error("job_already_terminal");

    job.progress = normalizeJobProgress(payload);
    job.updated_at = job.progress.at;
    this.markDirty();
    return { ok: true };
  }

  finishJob(jobId, agentId, payload) {
    const job = this._assertJobAgent(jobId, agentId);
    const terminal = new Set(["succeeded", "failed", "user_rejected", "cancelled", "deferred"]);
    if (terminal.has(job.status)) throw new Error("job_already_terminal");
    const st = String(payload.state || "").trim();
    if (!terminal.has(st)) throw new Error("invalid_terminal_state");
    job.status = st;
    job.exit_code = payload.exit_code != null ? Number(payload.exit_code) : null;
    job.duration_seconds = payload.duration_seconds != null ? Number(payload.duration_seconds) : null;
    job.cancelled = Boolean(payload.cancelled);
    job.reason = payload.reason != null ? String(payload.reason) : null;
    job.result_at = new Date().toISOString();
    job.updated_at = job.result_at;
    // Freeze any in-flight progress so a finished job never renders as a live transfer.
    if (job.progress && typeof job.progress === "object") job.progress.done = true;
    const logChunks = Array.isArray(job.log_events) ? job.log_events.length : 0;
    // eslint-disable-next-line no-console
    console.log(
      `[jobs] ${jobId} agent=${agentId} done status=${st} exit_code=${job.exit_code} duration_s=${job.duration_seconds} log_chunks=${logChunks} reason=${job.reason || "-"}`,
    );
    this.markDirty();
    const hist = buildJobRunHistoryConsoleRecord(job);
    if (hist) {
      // eslint-disable-next-line no-console
      console.log(`[jobs-history] ${jobId} run summary (truncated logs on console; full job in store and GET /api/v1/ui/jobs/${jobId}):\n` + JSON.stringify(hist, null, 2));
    }
    return { ok: true };
  }

  /**
   * Operator-initiated cancel request (from the portal, not the agent).
   *
   * A `queued` job was never dispatched to any agent, so it can be finalized as `cancelled`
   * immediately — there is nobody to wait on.
   *
   * `awaiting_user` is also finalized immediately: no install process has been spawned yet, and
   * the approval waiter is RAM-only. If the agent restarted (or never had agent-ui — e.g. Linux),
   * leaving the job flagged for agent confirmation wedges the host forever (single-in-flight).
   * A still-live waiter is unblocked via `cancelled_job_ids` (see getAssignmentsForAgent), which
   * keeps recently operator-cancelled jobs visible for a short grace window after terminalization.
   *
   * Anything already past approval (`downloading`, `running`) only gets `cancel_requested_at`
   * stamped: the agent is the only party that can actually kill an in-flight process, and it must
   * confirm via its normal `POST /jobs/{id}/result` call (state "cancelled") before the job is
   * truly done.
   */
  requestJobCancel(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error("unknown_job");
    if (JOB_TERMINAL_STATUSES.has(job.status)) throw new Error("job_already_terminal");
    const nowIso = new Date().toISOString();

    if (job.status === "queued" || job.status === "awaiting_user") {
      const previousStatus = job.status;
      job.status = "cancelled";
      job.cancelled = true;
      job.reason = "cancelled_by_operator";
      job.cancel_requested_at = nowIso;
      // Lets getAssignmentsForAgent keep this id in cancelled_job_ids briefly so a still-live
      // approval waiter can exit; not set for downloading/running cancels (agent must confirm).
      job.cancel_immediate = true;
      job.result_at = nowIso;
      job.updated_at = nowIso;
      this.markDirty();
      // eslint-disable-next-line no-console
      console.log(
        `[jobs] ${jobId} cancel requested while ${previousStatus} -> cancelled immediately` +
          (previousStatus === "queued" ? " (never dispatched)" : " (no process spawned yet)"),
      );
      return { ok: true, status: "cancelled", pending_agent_confirmation: false };
    }

    if (job.cancel_requested_at) {
      // Idempotent — operator clicked Cancel twice, or a retry; agent hasn't confirmed yet.
      return { ok: true, status: job.status, pending_agent_confirmation: true, already_requested: true };
    }

    job.cancel_requested_at = nowIso;
    job.updated_at = nowIso;
    this.markDirty();
    // eslint-disable-next-line no-console
    console.log(`[jobs] ${jobId} cancel requested (status=${job.status}) - awaiting agent confirmation`);
    return { ok: true, status: job.status, pending_agent_confirmation: true };
  }

  /**
   * Operator chose "defer" (postpone) in agent-ui: requeue instead of ending the job.
   *
   * Previously this was reported straight to `finishJob` with a terminal `deferred` state — with
   * nothing anywhere that ever re-served a job once it left `queued`, "defer" silently killed the
   * job despite its name. Now it goes back to `status: "queued"` (so the existing assignment
   * machinery just works unmodified) with a `retry_after` timestamp that `getAssignmentsForAgent`
   * checks before re-offering it — i.e. "ask me again in N minutes", not "never mind".
   *
   * `defer_count` is purely informational (surfaced to DevOps in the portal) — there is
   * deliberately no auto-escalation or hard cap here: an operator repeatedly deferring during a
   * live broadcast is a normal, expected pattern, and DevOps already has Cancel if a job is being
   * stalled indefinitely and they want it gone.
   */
  deferJob(jobId, agentId, minutes) {
    const job = this._assertJobAgent(jobId, agentId);
    if (JOB_TERMINAL_STATUSES.has(job.status)) throw new Error("job_already_terminal");
    const requested = Number(minutes);
    const m = Math.max(1, Math.min(MAX_DEFER_MINUTES, Number.isFinite(requested) && requested > 0 ? requested : DEFAULT_DEFER_MINUTES));
    const nowIso = new Date().toISOString();
    const retryAfter = new Date(Date.now() + m * 60 * 1000).toISOString();

    job.defer_count = Number.isFinite(job.defer_count) ? job.defer_count + 1 : 1;
    job.retry_after = retryAfter;
    job.status = "queued";
    job.updated_at = nowIso;
    // Progress belonged to the run that just deferred; a fresh run starting later should not
    // show stale bytes/pid from before. Any pending operator cancel is also cleared: deferring
    // means "not now", not "never" — if DevOps still wants it gone once it's re-queued, they can
    // cancel it again (it will show up as a plain queued job like any other).
    job.progress = null;
    job.cancel_requested_at = null;
    job.state_events.push({
      at: nowIso,
      state: "queued",
      detail: { reason: "deferred_by_operator", minutes: m, retry_after: retryAfter, defer_count: job.defer_count },
    });
    this.markDirty();
    // eslint-disable-next-line no-console
    console.log(
      `[jobs] ${jobId} agent=${agentId} deferred for ${m}m -> requeued, retry_after=${retryAfter} defer_count=${job.defer_count}`,
    );
    return { ok: true, status: "queued", retry_after: retryAfter, defer_count: job.defer_count };
  }

  /**
   * DevOps (or the operator, from agent-ui's own queued-jobs list) says "try this now" on a
   * deferred job instead of waiting out its snooze. Only meaningful for a `queued` job that still
   * has a future `retry_after` — clearing it just makes the very next assignment poll eligible to
   * serve it again immediately.
   *
   * @param {string|null} [requireAgentId] When called via the agent-ui proxy path (an agent
   *   acting on the local operator's behalf, not a portal operator), the caller's own agent_id —
   *   enforced against the job's targets so one host's agent can never reach into another's queue.
   */
  runJobNow(jobId, requireAgentId) {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error("unknown_job");
    if (requireAgentId && (!job.target_agent_ids || !job.target_agent_ids.includes(requireAgentId))) {
      throw new Error("job_agent_mismatch");
    }
    if (JOB_TERMINAL_STATUSES.has(job.status)) throw new Error("job_already_terminal");
    if (job.status !== "queued") throw new Error("job_not_deferred");
    if (!job.retry_after) return { ok: true, status: "queued", already_due: true };
    job.retry_after = null;
    job.updated_at = new Date().toISOString();
    this.markDirty();
    // eslint-disable-next-line no-console
    console.log(
      `[jobs] ${jobId} retry_after cleared (run now, requested_by=${requireAgentId ? `agent:${requireAgentId}` : "operator"}) -> eligible on next assignment poll`,
    );
    return { ok: true, status: "queued", already_due: false };
  }

  issueControlToken(agentId) {
    const token = randomToken();
    const nowMs = Date.now();
    const expiresAt = new Date(nowMs + this.controlTokenTtlSeconds * 1000).toISOString();
    const rec = this.agents.get(agentId);
    if (!rec) throw new Error("unknown_agent");

    if (rec.control_token) this.tokens.delete(rec.control_token);
    rec.control_token = token;
    rec.control_token_expires_at = expiresAt;
    rec.updated_at = new Date(nowMs).toISOString();
    this.tokens.set(token, { agent_id: agentId, expires_at: expiresAt });
    this.markDirty();
    return { control_token: token, control_token_expires_at: expiresAt };
  }

  /**
   * Serialized without indentation on purpose: heartbeats keep the store permanently dirty, so this
   * string is rebuilt on every flush interval, and pretty-printing inflated each one by roughly 2x
   * for a file no human reads directly (pipe it through `jq` when you need to).
   */
  _serializeState() {
    return JSON.stringify({
      version: 3,
      saved_at: new Date().toISOString(),
      agents: Array.from(this.agents.values()),
      jobs: Array.from(this.jobs.values()),
      job_seq: this.jobSeq,
      batch_seq: this.batchSeq,
      ui_views: this.uiViews,
      sleep_windows: Array.from(this.sleepWindows.values()),
      sleep_seq: this.sleepSeq,
      sleep_batch_seq: this.sleepBatchSeq,
      sleep_schedules: Array.from(this.sleepSchedules.values()),
      sleep_schedule_seq: this.sleepScheduleSeq,
      sleep_holds: Array.from(this.sleepHolds.entries()).map(([agent_id, until]) => ({ agent_id, until })),
      sleep_acks: Array.from(this.sleepAcks.values()),
    });
  }

  /**
   * Synchronous flush, for the shutdown path where returning to the event loop is not an option.
   *
   * `force` exists because a periodic async flush may be mid-await when the signal arrives: it has
   * already cleared `dirty` but its write will never finish, so honouring `dirty` here would exit
   * having persisted nothing. Writes via its own tmp path so it cannot interleave with that
   * in-flight write at the byte level.
   */
  flushToDisk({ force = false } = {}) {
    if (!this.stateFile) return false;
    if (!this.dirty && !force) return false;
    fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
    const tmpPath = `${this.stateFile}.tmp-sync`;
    fs.writeFileSync(tmpPath, this._serializeState(), "utf8");
    fs.renameSync(tmpPath, this.stateFile);
    this.dirty = false;
    return true;
  }

  /**
   * Periodic flush. Async so writing a multi-MB state file does not stall every in-flight heartbeat
   * and portal poll, and re-entrancy guarded so two flushes never race on the shared tmp path.
   * `dirty` is cleared before serializing: any mutation landing during the await re-marks it and is
   * picked up by the next tick, whereas clearing afterwards would discard it.
   */
  async flushToDiskAsync() {
    if (!this.stateFile || !this.dirty || this._flushing) return false;
    this._flushing = true;
    this.dirty = false;
    const tmpPath = `${this.stateFile}.tmp`;
    try {
      const data = this._serializeState();
      await fsp.mkdir(path.dirname(this.stateFile), { recursive: true });
      await fsp.writeFile(tmpPath, data, "utf8");
      await fsp.rename(tmpPath, this.stateFile);
      return true;
    } catch (e) {
      this.dirty = true;
      throw e;
    } finally {
      this._flushing = false;
    }
  }

  /**
   * Coarse in-memory footprint for diagnosing RSS growth without taking a heap snapshot. Counts
   * rather than sizes: the point is to show which collection is growing, not to be exact.
   */
  describeFootprint() {
    let serviceInstances = 0;
    let metricEvents = 0;
    let agentLogUploadEvents = 0;
    for (const rec of this.agents.values()) {
      serviceInstances += Array.isArray(rec.service_instances) ? rec.service_instances.length : 0;
      metricEvents += Array.isArray(rec.metric_events) ? rec.metric_events.length : 0;
      agentLogUploadEvents += Array.isArray(rec.log_upload_events) ? rec.log_upload_events.length : 0;
    }

    let activeJobs = 0;
    let jobLogEvents = 0;
    let jobLogChars = 0;
    const byWeight = [];
    for (const job of this.jobs.values()) {
      if (JOB_ACTIVE_STATUSES.has(String(job.status || ""))) activeJobs += 1;
      const events = Array.isArray(job.log_events) ? job.log_events.length : 0;
      const chars = sumJobLogChars(job.log_events);
      jobLogEvents += events;
      jobLogChars += chars;
      byWeight.push({ job_id: job.job_id, status: job.status || null, log_events: events, log_chars: chars });
    }
    byWeight.sort((a, b) => b.log_chars - a.log_chars);

    let stateFileBytes = null;
    try {
      if (this.stateFile) stateFileBytes = fs.statSync(this.stateFile).size;
    } catch {
      /* state file not written yet */
    }

    return {
      agents: this.agents.size,
      control_tokens: this.tokens.size,
      service_instances: serviceInstances,
      metric_events: metricEvents,
      agent_log_upload_events: agentLogUploadEvents,
      server_log_upload_events: this.serverLogUploadEvents.length,
      server_log_lines: this.serverLogLines.length,
      ui_views: this.uiViews.length,
      sleep_windows: this.sleepWindows.size,
      jobs: this.jobs.size,
      active_jobs: activeJobs,
      job_log_events: jobLogEvents,
      job_log_chars: jobLogChars,
      heaviest_jobs: byWeight.slice(0, 10),
      state_file_bytes: stateFileBytes,
      limits: {
        job_retention_max: this.jobRetentionMax,
        job_retention_ms: this.jobRetentionMs,
        job_log_max_chars: this.jobLogMaxChars,
        server_log_max_lines: this.serverLogMaxLines,
      },
    };
  }

  enroll(payload, observedClientIp) {
    const agentId = payload && payload.agent_id;
    if (!agentId) throw new Error("invalid_request");

    let rec = this.agents.get(agentId);
    if (!rec) {
      rec = {
        agent_id: agentId,
        control_token: null,
        control_token_expires_at: null,
        created_at: new Date().toISOString(),
        host_facts: payload.host_facts || {},
        tags: {},
        public_key_fingerprint: payload.public_key_fingerprint || null,
        last_seen_at: null,
        service_instances: [],
        log_upload_events: [],
      };
      this.agents.set(agentId, rec);
      this.markDirty();
    } else {
      rec.host_facts = payload.host_facts || rec.host_facts;
      rec.public_key_fingerprint = payload.public_key_fingerprint || rec.public_key_fingerprint;
      this.markDirty();
    }
    if (observedClientIp) {
      rec.observed_client_ip = observedClientIp;
      this.markDirty();
    }
    const tokenData = this.issueControlToken(agentId);

    return {
      agent_id: rec.agent_id,
      control_token: tokenData.control_token,
      control_token_expires_at: tokenData.control_token_expires_at,
      lease_seconds: 300,
      server_time: new Date().toISOString(),
    };
  }

  validateControlToken(token, expectedAgentId) {
    if (!token) return { ok: false, reason: "missing" };
    const meta = this.tokens.get(token);
    if (!meta) return { ok: false, reason: "unknown" };
    if (!meta.agent_id || meta.agent_id !== expectedAgentId) return { ok: false, reason: "agent_mismatch" };
    if (meta.expires_at) {
      const expMs = Date.parse(meta.expires_at);
      if (!Number.isNaN(expMs) && expMs <= Date.now()) {
        this.tokens.delete(token);
        const rec = this.agents.get(meta.agent_id);
        if (rec && rec.control_token === token) {
          rec.control_token = null;
          rec.control_token_expires_at = null;
          rec.updated_at = new Date().toISOString();
          this.markDirty();
        }
        return { ok: false, reason: "expired" };
      }
    }
    return { ok: true, agent_id: meta.agent_id, expires_at: meta.expires_at || null };
  }

  expireSleepWindows(nowMs = Date.now()) {
    let changed = false;
    for (const w of this.sleepWindows.values()) {
      if (sleepWindows.expireWindow(w, nowMs)) changed = true;
    }
    const before = this.sleepWindows.size;
    for (const [id, w] of this.sleepWindows) {
      if (!sleepWindows.shouldRetain(w, nowMs)) this.sleepWindows.delete(id);
    }
    if (this.sleepWindows.size !== before) changed = true;
    if (changed) this.markDirty();
    return changed;
  }

  openSleepWindow(agentId, nowMs = Date.now()) {
    let found = null;
    for (const w of this.sleepWindows.values()) {
      if (w.agent_id !== agentId) continue;
      if (!sleepWindows.isOpen(w, nowMs)) continue;
      if (!found || String(w.created_at) > String(found.created_at)) found = w;
    }
    return found;
  }

  scheduleForAgent(agentId) {
    for (const row of this.sleepSchedules.values()) {
      if (row.agent_ids.includes(agentId)) return row;
    }
    return null;
  }

  effectiveSleepWindow(agentId, nowMs = Date.now()) {
    const ack = this.sleepAcks.get(agentId) || null;
    return sleepSchedules.resolveSleep({
      agentId,
      nowMs,
      schedules: Array.from(this.sleepSchedules.values()),
      onceWindow: this.openSleepWindow(agentId, nowMs),
      holdUntil: this.sleepHolds.get(agentId) || null,
      ack,
    });
  }

  _assertWindowsAgents(agentIds) {
    for (const agentId of agentIds) {
      const rec = this.agents.get(agentId);
      if (!rec) throw new Error("unknown_agent");
      if (!sleepSchedules.isWindowsHost(rec.host_facts)) throw new Error("platform_not_windows");
    }
  }

  hostPortalOpts(agentId, nowMs) {
    return {
      deadTimeoutMs: this.deadTimeoutMs,
      nowMs,
      sleepWindow: this.effectiveSleepWindow(agentId, nowMs),
    };
  }

  _nextSleepId() {
    const id = `sleep-${this.sleepSeq}`;
    this.sleepSeq += 1;
    return id;
  }

  _nextSleepBatchId() {
    const id = `sleep-batch-${this.sleepBatchSeq}`;
    this.sleepBatchSeq += 1;
    return id;
  }

  _selectSleepWindows({ windowIds, batchId }) {
    const ids = new Set((Array.isArray(windowIds) ? windowIds : []).map((id) => String(id || "").trim()).filter(Boolean));
    const batch = batchId != null && String(batchId).trim() ? String(batchId).trim() : "";
    if (!ids.size && !batch) throw new Error("invalid_request");
    const out = [];
    for (const w of this.sleepWindows.values()) {
      if (ids.has(w.window_id) || (batch && w.batch_id === batch)) out.push(w);
    }
    return out;
  }

  createSleepWindows(payload) {
    const nowMs = Date.now();
    this.expireSleepWindows(nowMs);
    const body = payload && typeof payload === "object" ? payload : {};
    const agentIds = dedupeAgentIds(Array.isArray(body.agent_ids) ? body.agent_ids : []);
    if (!agentIds.length) throw new Error("agent_ids_required");
    const validated = sleepWindows.validateCreate({
      startsAt: body.starts_at,
      until: body.until,
      nowMs,
    });
    if (!validated.ok) throw new Error(validated.error);
    this._assertWindowsAgents(agentIds);
    for (const agentId of agentIds) {
      if (this.openSleepWindow(agentId, nowMs)) throw new Error("sleep_overlap");
    }
    const nowIso = new Date(nowMs).toISOString();
    const startsIso = new Date(validated.startMs).toISOString();
    const untilIso = new Date(validated.untilMs).toISOString();
    const timezone = body.timezone != null && String(body.timezone).trim()
      ? String(body.timezone).trim().slice(0, 80)
      : null;
    const batchId = this._nextSleepBatchId();
    const created = [];
    for (const agentId of agentIds) {
      const rec = {
        window_id: this._nextSleepId(),
        batch_id: batchId,
        agent_id: agentId,
        starts_at: startsIso,
        until: untilIso,
        timezone,
        status: "scheduled",
        deferred_reason: null,
        last_sleep_check_at: null,
        entered_at: null,
        created_at: nowIso,
        updated_at: nowIso,
      };
      this.sleepWindows.set(rec.window_id, rec);
      created.push(sleepWindows.publicWindow(rec));
    }
    this.markDirty();
    return { batch_id: batchId, windows: created };
  }

  listSleepWindows() {
    const nowMs = Date.now();
    this.expireSleepWindows(nowMs);
    return Array.from(this.sleepWindows.values())
      .filter((w) => sleepWindows.shouldList(w, nowMs))
      .map((w) => sleepWindows.publicWindow(w))
      .sort((a, b) => String(b.starts_at).localeCompare(String(a.starts_at)) || String(a.agent_id).localeCompare(String(b.agent_id)));
  }

  wakeSleepWindows(payload) {
    const nowMs = Date.now();
    this.expireSleepWindows(nowMs);
    const body = payload && typeof payload === "object" ? payload : {};
    const targets = this._selectSleepWindows({ windowIds: body.window_ids, batchId: body.batch_id });
    if (!targets.length) throw new Error("unknown_window");
    const nowIso = new Date(nowMs).toISOString();
    const agents = new Set();
    for (const w of targets) {
      if (!sleepWindows.OPEN_STATUSES.has(w.status)) continue;
      w.status = "woken";
      w.deferred_reason = null;
      w.updated_at = nowIso;
      agents.add(w.agent_id);
    }
    for (const agentId of agents) {
      const sched = this.scheduleForAgent(agentId);
      if (sched && sched.enabled !== false) {
        const occ = sleepSchedules.occurrence(sched, nowMs);
        if (occ.current) this.sleepHolds.set(agentId, new Date(occ.current.end).toISOString());
      }
      this.sleepAcks.delete(agentId);
    }
    this.markDirty();
    return { windows: targets.map((w) => sleepWindows.publicWindow(w)) };
  }

  extendSleepWindows(payload) {
    const nowMs = Date.now();
    this.expireSleepWindows(nowMs);
    const body = payload && typeof payload === "object" ? payload : {};
    const untilMs = sleepWindows.parseIso(body.until);
    if (!Number.isFinite(untilMs) || untilMs <= nowMs) throw new Error("invalid_window");
    const targets = this._selectSleepWindows({ windowIds: body.window_ids, batchId: body.batch_id });
    if (!targets.length) throw new Error("unknown_window");
    const untilIso = new Date(untilMs).toISOString();
    const nowIso = new Date(nowMs).toISOString();
    let changed = false;
    for (const w of targets) {
      if (!sleepWindows.OPEN_STATUSES.has(w.status)) continue;
      if (untilMs <= sleepWindows.parseIso(w.starts_at)) throw new Error("invalid_window");
      w.until = untilIso;
      w.updated_at = nowIso;
      changed = true;
    }
    if (!changed) throw new Error("unknown_window");
    this.markDirty();
    return { windows: targets.map((w) => sleepWindows.publicWindow(w)) };
  }

  noteSleepAck(agentId, ack, nowMs = Date.now()) {
    if (!ack || typeof ack !== "object") return;
    const effective = this.effectiveSleepWindow(agentId, nowMs);
    if (!effective) return;
    const reported = ack.window_id != null ? String(ack.window_id).trim() : "";
    if (reported && reported !== effective.window_id) return;
    const phase = String(ack.phase || "").trim();
    const nowIso = new Date(nowMs).toISOString();
    const stored = this.openSleepWindow(agentId, nowMs);
    if (phase === "deferred") {
      this.sleepAcks.set(agentId, { agent_id: agentId, window_id: effective.window_id, phase: "deferred", at: nowIso });
      if (stored && (!reported || reported === stored.window_id || stored.window_id === effective.window_id)) {
        stored.deferred_reason = "in_flight_job";
        stored.updated_at = nowIso;
      }
      this.markDirty();
      return;
    }
    if ((phase === "enter" || phase === "check") && nowMs >= sleepWindows.parseIso(effective.starts_at)) {
      this.sleepAcks.set(agentId, { agent_id: agentId, window_id: effective.window_id, phase: "enter", at: nowIso });
      if (stored && nowMs >= sleepWindows.parseIso(stored.starts_at)) {
        stored.status = "sleeping";
        stored.deferred_reason = null;
        stored.last_sleep_check_at = nowIso;
        if (!stored.entered_at) stored.entered_at = nowIso;
        stored.updated_at = nowIso;
      }
      this.markDirty();
    }
  }

  /**
   * Tiny liveness call during a sleep window. Does not touch inventory or metric episodes.
   * `action: "wake"` when nothing is in effect; otherwise the current directive.
   */
  sleepCheck(agentId, payload) {
    const nowMs = Date.now();
    this.expireSleepWindows(nowMs);
    const nowIso = new Date(nowMs).toISOString();
    const body = payload && typeof payload === "object" ? payload : {};
    const phase = String(body.phase || "check").trim() || "check";
    let w = this.effectiveSleepWindow(agentId, nowMs);
    if (!w) return { action: "wake", server_time: nowIso, sleep: null };
    const reported = body.window_id != null ? String(body.window_id).trim() : "";
    if (!reported || reported === w.window_id) {
      this.noteSleepAck(agentId, { window_id: w.window_id, phase }, nowMs);
      w = this.effectiveSleepWindow(agentId, nowMs) || w;
    }
    return {
      action: "sleep",
      server_time: nowIso,
      window_id: w.window_id,
      starts_at: w.starts_at,
      until: w.until,
    };
  }

  listSleepSchedules() {
    return Array.from(this.sleepSchedules.values())
      .map((row) => sleepSchedules.publicSchedule(row))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)) || String(a.schedule_id).localeCompare(String(b.schedule_id)));
  }

  createSleepSchedule(payload) {
    const body = payload && typeof payload === "object" ? payload : {};
    const draft = sleepSchedules.validateDraft(body);
    if (!draft.ok) throw new Error(draft.error);
    const agentIds = dedupeAgentIds(Array.isArray(body.agent_ids) ? body.agent_ids : []);
    this._assertWindowsAgents(agentIds);
    for (const agentId of agentIds) {
      if (this.scheduleForAgent(agentId)) throw new Error("agent_has_schedule");
    }
    const nowIso = new Date().toISOString();
    const row = {
      schedule_id: `sched-${this.sleepScheduleSeq}`,
      name: draft.name,
      days: draft.days,
      sleep_at: draft.sleep_at,
      wake_at: draft.wake_at,
      enabled: body.enabled !== false,
      agent_ids: agentIds,
      created_at: nowIso,
      updated_at: nowIso,
    };
    this.sleepScheduleSeq += 1;
    this.sleepSchedules.set(row.schedule_id, row);
    this.markDirty();
    return sleepSchedules.publicSchedule(row);
  }

  updateSleepSchedule(scheduleId, payload) {
    const row = this.sleepSchedules.get(String(scheduleId || "").trim());
    if (!row) throw new Error("unknown_schedule");
    const body = payload && typeof payload === "object" ? payload : {};
    if (body.name != null || body.days != null || body.sleep_at != null || body.wake_at != null) {
      const draft = sleepSchedules.validateDraft({
        name: body.name != null ? body.name : row.name,
        days: body.days != null ? body.days : row.days,
        sleep_at: body.sleep_at != null ? body.sleep_at : row.sleep_at,
        wake_at: body.wake_at != null ? body.wake_at : row.wake_at,
      });
      if (!draft.ok) throw new Error(draft.error);
      row.name = draft.name;
      row.days = draft.days;
      row.sleep_at = draft.sleep_at;
      row.wake_at = draft.wake_at;
    }
    if (typeof body.enabled === "boolean") row.enabled = body.enabled;
    row.updated_at = new Date().toISOString();
    this.markDirty();
    return sleepSchedules.publicSchedule(row);
  }

  deleteSleepSchedule(scheduleId) {
    const id = String(scheduleId || "").trim();
    const row = this.sleepSchedules.get(id);
    if (!row) throw new Error("unknown_schedule");
    for (const agentId of row.agent_ids) {
      const ack = this.sleepAcks.get(agentId);
      if (ack && String(ack.window_id).includes(id)) this.sleepAcks.delete(agentId);
    }
    this.sleepSchedules.delete(id);
    this.markDirty();
    return { schedule_id: id, deleted: true };
  }

  setSleepScheduleAgents(scheduleId, payload) {
    const row = this.sleepSchedules.get(String(scheduleId || "").trim());
    if (!row) throw new Error("unknown_schedule");
    const body = payload && typeof payload === "object" ? payload : {};
    const op = String(body.op || "").trim();
    const agentIds = dedupeAgentIds(Array.isArray(body.agent_ids) ? body.agent_ids : []);
    if (!agentIds.length || (op !== "add" && op !== "remove")) throw new Error("invalid_request");
    if (op === "add") {
      this._assertWindowsAgents(agentIds);
      for (const agentId of agentIds) {
        const owner = this.scheduleForAgent(agentId);
        if (owner && owner.schedule_id !== row.schedule_id) throw new Error("agent_has_schedule");
        if (!row.agent_ids.includes(agentId)) row.agent_ids.push(agentId);
      }
    } else {
      const drop = new Set(agentIds);
      row.agent_ids = row.agent_ids.filter((id) => !drop.has(id));
      for (const agentId of agentIds) {
        const ack = this.sleepAcks.get(agentId);
        if (ack && String(ack.window_id).includes(row.schedule_id)) this.sleepAcks.delete(agentId);
      }
    }
    row.updated_at = new Date().toISOString();
    this.markDirty();
    return sleepSchedules.publicSchedule(row);
  }

  createSleepNow(payload) {
    const nowMs = Date.now();
    this.expireSleepWindows(nowMs);
    const body = payload && typeof payload === "object" ? payload : {};
    const agentIds = dedupeAgentIds(Array.isArray(body.agent_ids) ? body.agent_ids : []);
    if (!agentIds.length) throw new Error("agent_ids_required");
    const untilMs = sleepSchedules.presetUntilMs(body.preset, nowMs);
    if (!Number.isFinite(untilMs) || untilMs <= nowMs) throw new Error("invalid_window");
    this._assertWindowsAgents(agentIds);
    const nowIso = new Date(nowMs).toISOString();
    const untilIso = new Date(untilMs).toISOString();
    const batchId = this._nextSleepBatchId();
    const created = [];
    for (const agentId of agentIds) {
      const existing = this.openSleepWindow(agentId, nowMs);
      if (existing) {
        existing.starts_at = nowIso;
        existing.until = untilIso;
        existing.status = "scheduled";
        existing.deferred_reason = null;
        existing.updated_at = nowIso;
        existing.timezone = "UTC";
        created.push(sleepWindows.publicWindow(existing));
        continue;
      }
      const rec = {
        window_id: this._nextSleepId(),
        batch_id: batchId,
        agent_id: agentId,
        starts_at: nowIso,
        until: untilIso,
        timezone: "UTC",
        status: "scheduled",
        deferred_reason: null,
        last_sleep_check_at: null,
        entered_at: null,
        created_at: nowIso,
        updated_at: nowIso,
      };
      this.sleepWindows.set(rec.window_id, rec);
      created.push(sleepWindows.publicWindow(rec));
    }
    this.markDirty();
    return { batch_id: batchId, windows: created };
  }

  wakeAgents(agentIds) {
    const ids = dedupeAgentIds(Array.isArray(agentIds) ? agentIds : []);
    if (!ids.length) throw new Error("agent_ids_required");
    const nowMs = Date.now();
    this.expireSleepWindows(nowMs);
    const nowIso = new Date(nowMs).toISOString();
    for (const agentId of ids) {
      if (!this.agents.has(agentId)) throw new Error("unknown_agent");
      for (const w of this.sleepWindows.values()) {
        if (w.agent_id !== agentId || !sleepWindows.OPEN_STATUSES.has(w.status)) continue;
        w.status = "woken";
        w.deferred_reason = null;
        w.updated_at = nowIso;
      }
      const sched = this.scheduleForAgent(agentId);
      if (sched && sched.enabled !== false) {
        const occ = sleepSchedules.occurrence(sched, nowMs);
        if (occ.current) this.sleepHolds.set(agentId, new Date(occ.current.end).toISOString());
      }
      this.sleepAcks.delete(agentId);
    }
    this.markDirty();
    return { agent_ids: ids, woken_at: nowIso };
  }

  sleepBoard() {
    const nowMs = Date.now();
    this.expireSleepWindows(nowMs);
    const schedules = this.listSleepSchedules();
    const hosts = this.getPortalHostsList().filter(
      (host) => host.os_family === "windows" || host.commands_platform === "win",
    );
    const scheduleByAgent = new Map();
    for (const row of schedules) {
      for (const agentId of row.agent_ids) scheduleByAgent.set(agentId, row);
    }
    let awake = 0;
    let sleeping = 0;
    let offline = 0;
    const rows = hosts.map((host) => {
      const sched = scheduleByAgent.get(host.agent_id) || null;
      const occ = sched && sched.enabled ? sleepSchedules.occurrence(sched, nowMs) : { current: null, next: null };
      let nextEvent = null;
      if (host.agent_status === "sleeping" && host.sleep && host.sleep.until) {
        nextEvent = { kind: "wake", at: host.sleep.until };
        sleeping += 1;
      } else if (host.agent_status === "dead") {
        offline += 1;
      } else if (host.sleep && host.sleep.deferred_reason === "in_flight_job") {
        nextEvent = { kind: "sleep", at: host.sleep.starts_at };
        awake += 1;
      } else if (host.sleep && host.sleep.status === "scheduled") {
        nextEvent = { kind: "sleep", at: host.sleep.starts_at };
        awake += 1;
      } else if (occ.next) {
        nextEvent = { kind: "sleep", at: new Date(occ.next.start).toISOString() };
        awake += 1;
      } else {
        awake += 1;
      }
      return {
        ...host,
        schedule_id: sched ? sched.schedule_id : null,
        schedule_name: sched ? sched.name : null,
        next_event: nextEvent,
      };
    });
    return {
      stats: {
        awake,
        sleeping,
        offline,
        active_schedules: schedules.filter((row) => row.enabled).length,
        unscheduled: hosts.filter((host) => !scheduleByAgent.has(host.agent_id)).length,
      },
      schedules,
      hosts: rows,
    };
  }

  heartbeat(agentIdPath, payload, token, observedClientIp) {
    const agentId = payload && payload.agent_id;
    if (!agentIdPath || !agentId || agentId !== agentIdPath) throw new Error("invalid_request");
    const tokenCheck = this.validateControlToken(token, agentIdPath);
    if (!tokenCheck.ok) throw new Error("unauthorized");

    const rec = this.agents.get(agentIdPath);
    if (!rec) throw new Error("unknown_agent");

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    this.expireSleepWindows(nowMs);
    if (payload.sleeping === true) {
      rec.last_seen_at = nowIso;
      if (observedClientIp) rec.observed_client_ip = observedClientIp;
      rec.host_status = sleepWindows.mergeSleepingHostStatus(rec.host_status, payload.host_status);
      const active = this.effectiveSleepWindow(agentIdPath, nowMs);
      if (active && nowMs >= sleepWindows.parseIso(active.starts_at)) {
        const phase = payload.sleep_ack && payload.sleep_ack.phase === "deferred" ? "deferred" : "enter";
        this.noteSleepAck(agentIdPath, { window_id: active.window_id, phase }, nowMs);
      } else if (payload.sleep_ack && typeof payload.sleep_ack === "object") {
        this.noteSleepAck(agentIdPath, payload.sleep_ack, nowMs);
      }
      rec.updated_at = rec.last_seen_at;
      this.markDirty();
      return this._heartbeatResponse(agentIdPath, tokenCheck, nowMs, nowIso);
    }
    if (payload.sleep_ack && typeof payload.sleep_ack === "object") {
      this.noteSleepAck(agentIdPath, payload.sleep_ack, nowMs);
    }
    rec.last_seen_at = nowIso;
    if (observedClientIp) rec.observed_client_ip = observedClientIp;
    if (payload.host_facts && typeof payload.host_facts === "object") {
      rec.host_facts = { ...(rec.host_facts || {}), ...payload.host_facts };
    }
    rec.host_status = payload.host_status || {};
    this.recordAgentLogUploadStatus(agentIdPath, rec.host_status && rec.host_status.log_upload ? rec.host_status.log_upload : null, nowIso);
    const incoming = Array.isArray(payload.service_instances) ? payload.service_instances : [];

    const keyOf = (s) => this._serviceKey(s.service_type, s.instance_key);
    const existingMap = new Map((rec.service_instances || []).map((s) => [keyOf(s), s]));
    const seen = new Set();

    // Upsert all incoming services as live with fresh heartbeat timestamp.
    for (const s of incoming) {
      const k = keyOf(s);
      seen.add(k);
      const prev = existingMap.get(k) || {};
      existingMap.set(k, {
        service_type: s.service_type,
        instance_key: s.instance_key,
        version: s.version || null,
        pid: s.pid || null,
        tags: { ...(prev.tags && typeof prev.tags === "object" ? prev.tags : {}), ...(s.tags && typeof s.tags === "object" ? s.tags : {}) },
        group: { ...(prev.group && typeof prev.group === "object" ? prev.group : {}), ...(s.group && typeof s.group === "object" ? s.group : {}) },
        links: this._mergeLinks(s.links, prev.links),
        install_root: s.install_root || null,
        config_roots: Array.isArray(s.config_roots) ? s.config_roots : [],
        config_files: Array.isArray(s.config_files) ? s.config_files : [],
        log_targets: Array.isArray(s.log_targets) ? s.log_targets : (Array.isArray(prev.log_targets) ? prev.log_targets : []),
        safe_config: s.safe_config && typeof s.safe_config === "object" ? s.safe_config : (prev.safe_config || {}),
        cognito_pools: Array.isArray(s.cognito_pools) ? s.cognito_pools : (Array.isArray(prev.cognito_pools) ? prev.cognito_pools : null),
        cognito_pools_error:
          s.cognito_pools_error != null && String(s.cognito_pools_error).trim()
            ? String(s.cognito_pools_error)
            : prev.cognito_pools_error || null,
        discovery: s.discovery && typeof s.discovery === "object" ? s.discovery : (prev.discovery || null),
        shared_pid: typeof s.shared_pid === "boolean" ? s.shared_pid : Boolean(prev.shared_pid),
        last_started_at: s.last_started_at || prev.last_started_at || null,
        process_metrics:
          s.process_metrics && typeof s.process_metrics === "object" ? s.process_metrics : (prev.process_metrics || null),
        health: s.health && typeof s.health === "object" ? s.health : (prev.health || null),
        counters: s.counters && typeof s.counters === "object" ? s.counters : (prev.counters || {}),
        // service heartbeat from control-plane perspective
        first_seen_at: prev.first_seen_at || nowIso,
        last_seen_at: nowIso,
        missing_since_at: null,
        status: "live",
      });
    }

    // Mark disappeared services as missing/dead.
    for (const [k, s] of existingMap.entries()) {
      if (seen.has(k)) continue;
      const missingSinceAt = s.missing_since_at || nowIso;
      const missingSinceMs = Date.parse(missingSinceAt);
      const missingForMs = Number.isNaN(missingSinceMs) ? 0 : nowMs - missingSinceMs;
      const status = missingForMs >= this.deadTimeoutMs ? "dead" : "missing";

      existingMap.set(k, {
        ...s,
        missing_since_at: missingSinceAt,
        status,
      });
    }

    rec.service_instances = Array.from(existingMap.values());
    metricEpisodes.processHostMetrics(rec, {
      nowMs,
      nowIso,
      deadTimeoutMs: this.deadTimeoutMs,
      cpuThreshold: this.metricCpuThreshold,
      memThreshold: this.metricMemThreshold,
      effectiveStatusFn: (s) => portalModel.effectiveServiceStatus(rec, s, this.deadTimeoutMs, nowMs),
    });
    rec.updated_at = rec.last_seen_at;
    this.markDirty();

    return this._heartbeatResponse(agentIdPath, tokenCheck, nowMs, nowIso);
  }

  _heartbeatResponse(agentId, tokenCheck, nowMs, nowIso) {
    const directive = sleepWindows.directiveFor(this.effectiveSleepWindow(agentId, nowMs), nowMs);
    const heartbeatResponse = {
      lease_seconds: 300,
      next_heartbeat_in_seconds: 30,
      server_time: nowIso,
      sleep: directive,
    };
    if (tokenCheck && tokenCheck.expires_at) {
      const expMs = Date.parse(tokenCheck.expires_at);
      const rotateBeforeMs = this.controlTokenRotateBeforeSeconds * 1000;
      if (!Number.isNaN(expMs) && expMs - nowMs <= rotateBeforeMs) {
        const rotated = this.issueControlToken(agentId);
        heartbeatResponse.control_token = rotated.control_token;
        heartbeatResponse.control_token_expires_at = rotated.control_token_expires_at;
      }
    }
    return heartbeatResponse;
  }

  recordAgentLogUploadStatus(agentId, logUploadStatus, observedAtIso) {
    const rec = this.agents.get(agentId);
    if (!rec) return;
    const st = logUploadStatus && typeof logUploadStatus === "object" ? logUploadStatus : null;
    if (!st) return;
    const run = st.last_run && typeof st.last_run === "object" ? st.last_run : {};
    const errorsCount = Array.isArray(run.errors) ? run.errors.length : 0;
    const errorSamples = Array.isArray(run.errors)
      ? run.errors.slice(0, 3).map((er) => {
        const e = er && typeof er === "object" ? er : {};
        const file = e.file ? String(e.file) : "";
        const phase = e.phase ? String(e.phase) : "";
        const msg = e.message ? String(e.message) : "";
        return [file, phase, msg].filter(Boolean).join(" | ").slice(0, 220);
      }).filter(Boolean)
      : [];
    const event = {
      at: observedAtIso || new Date().toISOString(),
      source: "agent-heartbeat",
      mode: st.mode || null,
      run_at: run.at || null,
      uploaded: Number.isFinite(Number(run.uploaded)) ? Number(run.uploaded) : 0,
      skipped: Number.isFinite(Number(run.skipped)) ? Number(run.skipped) : 0,
      unreadable: Number.isFinite(Number(run.unreadable)) ? Number(run.unreadable) : 0,
      errors: errorsCount,
      last_error: st.last_error || null,
      error_samples: errorSamples,
    };
    const prev = Array.isArray(rec.log_upload_events) && rec.log_upload_events.length ? rec.log_upload_events[rec.log_upload_events.length - 1] : null;
    if (
      prev &&
      prev.run_at === event.run_at &&
      prev.mode === event.mode &&
      prev.uploaded === event.uploaded &&
      prev.skipped === event.skipped &&
      prev.errors === event.errors &&
      prev.last_error === event.last_error &&
      JSON.stringify(prev.error_samples || []) === JSON.stringify(event.error_samples || [])
    ) {
      return;
    }
    rec.log_upload_events = pushBounded(rec.log_upload_events, event, this.logUploadEventsMax);
    this.markDirty();
  }

  recordServerLogUploadEvent(event) {
    this.serverLogUploadEvents = pushBounded(
      this.serverLogUploadEvents,
      {
        at: new Date().toISOString(),
        ...event,
      },
      this.logUploadEventsMax * 5,
    );
  }

  recordServerLogLine(level, message) {
    const line = `[${new Date().toISOString()}] [${String(level || "info").toUpperCase()}] ${String(message || "")}`;
    this.serverLogLines = pushBounded(this.serverLogLines, line, this.serverLogMaxLines);
  }

  getAgentLogUploadEvents(agentId, limit = 200) {
    const rec = this.agents.get(agentId);
    if (!rec) return [];
    const arr = Array.isArray(rec.log_upload_events) ? rec.log_upload_events : [];
    const lim = Math.max(1, Number(limit || 200));
    return arr.slice(-lim).reverse();
  }

  getServerLogUploadEvents(limit = 300, agentId = "") {
    const lim = Math.max(1, Number(limit || 300));
    const normalizedAgentId = String(agentId || "").trim();
    const arr = this.serverLogUploadEvents.filter((e) => (normalizedAgentId ? String(e.agent_id || "") === normalizedAgentId : true));
    return arr.slice(-lim).reverse();
  }

  getTextLogView(type, agentId, mode, lines) {
    const t = String(type || "").trim().toLowerCase();
    const m = String(mode || "tail").trim().toLowerCase();
    const lineLimit = Math.min(10000, Math.max(1, Number(lines || 200)));
    if (t === "host_events") {
      if (!agentId) return "agent_id is required for host_events.";
      const events = this.getAgentLogUploadEvents(agentId, 2000);
      const text = events
        .map((e) => {
          const samples = Array.isArray(e.error_samples) && e.error_samples.length ? ` | samples=${e.error_samples.join(" || ")}` : "";
          return `[${e.at || "-"}] mode=${e.mode || "-"} uploaded=${e.uploaded} skipped=${e.skipped} unreadable=${e.unreadable} errors=${e.errors} last_error=${e.last_error || "-"}${samples}`;
        })
        .join("\n");
      return m === "full" ? text : tailTextLines(text, lineLimit);
    }
    if (t === "file_upload") {
      const events = this.getServerLogUploadEvents(5000, agentId || "");
      const text = events
        .map((e) => {
          return `[${e.at || "-"}] outcome=${e.outcome || "-"} agent=${e.agent_id || "-"} service=${e.service_type || "-"} file=${e.file || "-"} bytes=${e.bytes == null ? "-" : e.bytes} msg=${e.message || "-"}`;
        })
        .join("\n");
      return m === "full" ? text : tailTextLines(text, lineLimit);
    }
    if (t === "server") {
      const text = this.serverLogLines.join("\n");
      return m === "full" ? text : tailTextLines(text, lineLimit);
    }
    return `unknown log type: ${type}`;
  }

  getHostsView() {
    const hosts = [];
    for (const rec of this.agents.values()) {
      const services = (rec.service_instances || []).map((s) => ({
        service_type: s.service_type,
        instance_key: s.instance_key,
        version: s.version || null,
        pid: s.pid || null,
      }));
      hosts.push({
        agent_id: rec.agent_id,
        host_facts: rec.host_facts,
        tags: portalModel.effectiveHostTags(rec),
        last_seen_at: rec.last_seen_at,
        services,
      });
    }
    return hosts;
  }

  getHostsSummary() {
    const hosts = [];
    const nowMs = Date.now();
    this.expireSleepWindows(nowMs);
    for (const rec of this.agents.values()) {
      const sleepWindow = this.effectiveSleepWindow(rec.agent_id, nowMs);
      const services = (rec.service_instances || []).map((s) => {
        const effective = portalModel.effectiveServiceStatus(rec, s, this.deadTimeoutMs, nowMs, sleepWindow);
        return {
          service_type: s.service_type || "unknown",
          instance_key: s.instance_key || "?",
          version: s.version || null,
          pid: s.pid || null,
          tags: s.tags && typeof s.tags === "object" ? s.tags : {},
          group: s.group && typeof s.group === "object" ? s.group : {},
          links: Array.isArray(s.links) ? s.links : [],
          status: effective.status,
          last_seen_at: s.last_seen_at || null,
          missing_since_at: effective.missing_since_at,
        };
      });
      const serviceNames = services.map((s) => {
        return `${s.service_type}(${s.instance_key})`;
      });
      const statusCounters = services.reduce(
        (acc, s) => {
          acc[s.status] = (acc[s.status] || 0) + 1;
          return acc;
        },
        { live: 0, missing: 0, dead: 0 },
      );
      const lastSeenMs = rec.last_seen_at ? Date.parse(rec.last_seen_at) : NaN;
      const hostHeartbeatFresh = Number.isFinite(lastSeenMs) ? (nowMs - lastSeenMs) < this.deadTimeoutMs : false;
      const hostHealth =
        rec.host_status &&
        rec.host_status.health &&
        typeof rec.host_status.health === "object" &&
        rec.host_status.health.status != null
          ? String(rec.host_status.health.status).trim().toLowerCase()
          : "";
      const sleepOverride = sleepWindows.connectivityOverride(sleepWindow, nowMs, rec.last_seen_at, this.deadTimeoutMs);
      const agentStatus = sleepOverride || (hostHeartbeatFresh ? (hostHealth || "live") : "dead");
      hosts.push({
        agent_id: rec.agent_id,
        host_facts: rec.host_facts || {},
        commands_platform: commandsPlatform.platformFromHostFacts(rec.host_facts),
        os_family: rec.host_facts && rec.host_facts.os_family ? rec.host_facts.os_family : null,
        tags: portalModel.effectiveHostTags(rec),
        service_count: services.length,
        services,
        log_upload_status:
          rec.host_status && rec.host_status.log_upload && typeof rec.host_status.log_upload === "object"
            ? rec.host_status.log_upload
            : null,
        agent_status: agentStatus,
        services_short: serviceNames,
        status_counters: statusCounters,
        summary: `${rec.agent_id} -> ${serviceNames.join(", ")}`,
        last_seen_at: rec.last_seen_at,
      });
    }
    return hosts;
  }

  getServicesList() {
    const rows = [];
    const nowMs = Date.now();
    this.expireSleepWindows(nowMs);
    for (const rec of this.agents.values()) {
      const optsBase = this.hostPortalOpts(rec.agent_id, nowMs);
      const services = Array.isArray(rec.service_instances) ? rec.service_instances : [];
      const opts = { ...optsBase, sharedPidSet: portalModel.sharedPidSetForHost(rec, optsBase) };
      for (const s of services) {
        rows.push(portalModel.buildServiceListItem(rec, s, opts));
      }
    }
    return rows;
  }

  getEnvironmentServicesList() {
    const rows = this.getServicesList().map((r) => ({
      ...r,
      environment: r.environment || "unassigned",
    }));
    rows.sort((a, b) => String(a.environment).localeCompare(String(b.environment)));
    return rows;
  }

  setAgentTags(agentId, tags) {
    const rec = this.agents.get(agentId);
    if (!rec) throw new Error("unknown_agent");
    rec.tags = tags && typeof tags === "object" ? tags : {};
    rec.updated_at = new Date().toISOString();
    this.markDirty();
    return { agent_id: rec.agent_id, tags: rec.tags, updated_at: rec.updated_at };
  }

  setServiceTags(agentId, serviceType, instanceKey, tags) {
    const rec = this.agents.get(agentId);
    if (!rec) throw new Error("unknown_agent");
    const keyOf = (s) => this._serviceKey(s.service_type, s.instance_key);
    const target = this._serviceKey(serviceType, instanceKey);
    let found = false;
    rec.service_instances = (rec.service_instances || []).map((s) => {
      if (keyOf(s) !== target) return s;
      found = true;
      return { ...s, tags: tags && typeof tags === "object" ? tags : {} };
    });
    if (!found) throw new Error("unknown_service_instance");
    rec.updated_at = new Date().toISOString();
    this.markDirty();
    return { agent_id: rec.agent_id, service_type: serviceType, instance_key: instanceKey, tags: tags || {}, updated_at: rec.updated_at };
  }

  setServiceMetadata(agentId, serviceType, instanceKey, metadata) {
    const rec = this.agents.get(agentId);
    if (!rec) throw new Error("unknown_agent");
    const target = this._serviceKey(serviceType, instanceKey);
    let found = false;
    rec.service_instances = (rec.service_instances || []).map((s) => {
      if (this._serviceKey(s.service_type, s.instance_key) !== target) return s;
      found = true;
      const group = metadata.group && typeof metadata.group === "object" ? metadata.group : (s.group || {});
      const links = Array.isArray(metadata.links) ? metadata.links.filter((x) => x && x.url) : (Array.isArray(s.links) ? s.links : []);
      return { ...s, group, links };
    });
    if (!found) throw new Error("unknown_service_instance");
    rec.updated_at = new Date().toISOString();
    this.markDirty();
    return {
      agent_id: rec.agent_id,
      service_type: serviceType,
      instance_key: instanceKey,
      updated_at: rec.updated_at,
    };
  }

  getServiceInstance(agentId, serviceType, instanceKey) {
    const rec = this.agents.get(agentId);
    if (!rec) return null;
    const target = this._serviceKey(serviceType, instanceKey);
    for (const s of rec.service_instances || []) {
      if (this._serviceKey(s.service_type, s.instance_key) === target) return s;
    }
    return null;
  }

  deleteServiceInstance(agentId, serviceType, instanceKey) {
    const rec = this.agents.get(agentId);
    if (!rec) throw new Error("unknown_agent");
    const target = this._serviceKey(serviceType, instanceKey);
    const idx = (rec.service_instances || []).findIndex((s) => this._serviceKey(s.service_type, s.instance_key) === target);
    if (idx < 0) throw new Error("unknown_service_instance");
    const svc = rec.service_instances[idx];
    if (svc.status !== "dead") throw new Error("service_not_dead");
    rec.service_instances.splice(idx, 1);
    rec.updated_at = new Date().toISOString();
    this.markDirty();
    return { agent_id: rec.agent_id, service_type: svc.service_type, instance_key: svc.instance_key, deleted: true, updated_at: rec.updated_at };
  }

  deleteAgent(agentId) {
    const rec = this.agents.get(agentId);
    if (!rec) throw new Error("unknown_agent");
    this.agents.delete(agentId);
    for (const [id, w] of this.sleepWindows) {
      if (w.agent_id === agentId) this.sleepWindows.delete(id);
    }
    this.sleepHolds.delete(agentId);
    this.sleepAcks.delete(agentId);
    for (const sched of this.sleepSchedules.values()) {
      const next = sched.agent_ids.filter((id) => id !== agentId);
      if (next.length !== sched.agent_ids.length) {
        sched.agent_ids = next;
        sched.updated_at = new Date().toISOString();
      }
    }
    this.markDirty();
    return { agent_id: agentId, deleted: true, deleted_at: new Date().toISOString() };
  }

  getPortalHostsList() {
    const hosts = [];
    const nowMs = Date.now();
    this.expireSleepWindows(nowMs);
    for (const rec of this.agents.values()) {
      hosts.push(portalModel.buildHostListItem(rec, this.hostPortalOpts(rec.agent_id, nowMs)));
    }
    hosts.sort((a, b) => String(a.display_hostname || a.agent_id).localeCompare(String(b.display_hostname || b.agent_id)));
    return hosts;
  }

  getPortalAlerts(query = {}) {
    return metricEpisodes.listAlertsFromAgents(this.agents.values(), query, {
      hostTagsFn: (rec) => portalModel.effectiveHostTags(rec),
      environmentsFn: (rec) => portalModel.hostEnvironments(rec),
      productsFn: (rec) => portalModel.hostProducts(rec),
      displayHostnameFn: (rec) => portalModel.displayHostname(rec.host_facts),
    });
  }

  getPortalHostDetail(agentId) {
    const rec = this.agents.get(agentId);
    if (!rec) return null;
    const nowMs = Date.now();
    this.expireSleepWindows(nowMs);
    return portalModel.buildHostDetail(rec, this.hostPortalOpts(agentId, nowMs));
  }

  getPortalHostServices(agentId) {
    const rec = this.agents.get(agentId);
    if (!rec) return null;
    const nowMs = Date.now();
    this.expireSleepWindows(nowMs);
    const optsBase = this.hostPortalOpts(agentId, nowMs);
    const opts = { ...optsBase, sharedPidSet: portalModel.sharedPidSetForHost(rec, optsBase) };
    const services = Array.isArray(rec.service_instances) ? rec.service_instances : [];
    return services.map((s) => portalModel.buildHostServiceRow(rec, s, opts));
  }

  listUiViews(userId, pageType) {
    const uid = String(userId || "");
    const pt = String(pageType || "hosts");
    const saved = this.uiViews.filter((v) => v && v.ownerUserId === uid && v.pageType === pt);
    const seeds = Object.values(portalViews.seedPresetsForPageType(pt));
    return [...seeds, ...saved];
  }

  getUiView(viewId, userId, pageType) {
    const id = String(viewId || "");
    const pt = String(pageType || "");
    if (pt) {
      const seed = portalViews.seedPresetsForPageType(pt)[id];
      if (seed) return seed;
    }
    const uid = String(userId || "");
    const saved = portalViews.findSavedView(this.uiViews, uid, id, pt || null);
    if (saved) return saved;
    if (!pt) {
      const hostsSeed = portalViews.HOSTS_SEED_PRESETS[id];
      if (hostsSeed) return hostsSeed;
    }
    return null;
  }

  createUiView(userId, payload) {
    const uid = String(userId || "").trim();
    if (!uid) throw new Error("view_owner_required");
    const pageType = String(payload?.pageType || "hosts");
    const normalize =
      pageType === "services" ? portalViews.normalizeServicesViewPayload : portalViews.normalizeHostsViewPayload;
    const seeds = portalViews.seedPresetsForPageType(pageType);
    let view = normalize(payload, uid, null);
    if (seeds[view.id]) {
      view = { ...view, id: `${view.id}-${Date.now()}` };
    }
    if (portalViews.findSavedView(this.uiViews, uid, view.id, pageType)) {
      throw new Error("view_id_conflict");
    }
    this.uiViews.push(view);
    this.markDirty();
    return view;
  }

  updateUiView(viewId, userId, payload) {
    const id = String(viewId || "");
    const uid = String(userId || "");
    const pageTypeHint = String(payload?.pageType || "");
    const idx = portalViews.findSavedViewIndex(this.uiViews, uid, id, pageTypeHint || null);
    if (idx < 0) throw new Error("unknown_view");
    const existing = this.uiViews[idx];
    const pageType = String(pageTypeHint || existing?.pageType || "hosts");
    if (portalViews.isReadOnlySeed(pageType, id)) throw new Error("view_read_only");
    const normalize =
      pageType === "services" ? portalViews.normalizeServicesViewPayload : portalViews.normalizeHostsViewPayload;
    const view = normalize(payload, uid, existing);
    view.id = id;
    view.createdAt = existing.createdAt || view.createdAt;
    this.uiViews[idx] = view;
    this.markDirty();
    return view;
  }

  deleteUiView(viewId, userId, pageType) {
    const id = String(viewId || "");
    const pt = String(pageType || "");
    const readOnly =
      pt === "services"
        ? portalViews.SERVICES_SEED_PRESETS[id]
        : pt === "hosts"
          ? portalViews.HOSTS_SEED_PRESETS[id]
          : portalViews.HOSTS_SEED_PRESETS[id] || portalViews.SERVICES_SEED_PRESETS[id];
    if (readOnly) throw new Error("view_read_only");
    const uid = String(userId || "");
    const before = this.uiViews.length;
    this.uiViews = this.uiViews.filter((v) => {
      if (!v || v.id !== id || v.ownerUserId !== uid) return true;
      if (pt && v.pageType !== pt) return true;
      return false;
    });
    if (this.uiViews.length === before) throw new Error("unknown_view");
    this.markDirty();
    return { id, deleted: true };
  }
}

async function main() {
  const host = config.CONTROL_PLANE_BIND;
  const port = config.CONTROL_PLANE_PORT;
  const debugToken = config.CONTROL_PLANE_DEBUG_TOKEN || null;
  const uiToken = config.CONTROL_PLANE_UI_TOKEN || debugToken;
  const integrationToken = config.CONTROL_PLANE_INTEGRATION_TOKEN || null;
  const corsOrigins = parseCorsOrigins(config.CONTROL_PLANE_CORS_ORIGINS);
  /** /api/v1/debug/* is served only when a debug token is explicitly configured. */
  const debugRoutesEnabled = Boolean(debugToken);
  const bootstrapToken = config.CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN;
  const controlTokenTtlSeconds = config.CONTROL_PLANE_CONTROL_TOKEN_TTL_SECONDS;
  const controlTokenRotateBeforeSeconds = config.CONTROL_PLANE_CONTROL_TOKEN_ROTATE_BEFORE_SECONDS;
  const deadTimeoutMs = config.CONTROL_PLANE_SERVICE_DEAD_TIMEOUT_MS;
  const cleanupTimeoutMs = config.CONTROL_PLANE_SERVICE_CLEANUP_TIMEOUT_MS;
  const metricCpuThreshold = config.CONTROL_PLANE_METRIC_CPU_THRESHOLD;
  const metricMemThreshold = config.CONTROL_PLANE_METRIC_MEM_THRESHOLD;
  const stateFile = config.CONTROL_PLANE_STATE_FILE;
  const stateFlushMs = config.CONTROL_PLANE_STATE_FLUSH_MS;
  const cognitoPoolId = String(config.COGNITO_POOL_ID || "").trim();
  const cognitoClientId = String(config.COGNITO_CLIENT_ID || "").trim();
  const cognitoClientSecret = String(config.COGNITO_CLIENT_SECRET || "").trim() || undefined;
  const cognitoAdminGroup = String(config.COGNITO_ADMIN_GROUP || "control-plane").trim().toUpperCase();
  const cognitoCookieSecure = Boolean(config.COGNITO_COOKIE_SECURE);
  const authVerbose = Boolean(config.CONTROL_PLANE_AUTH_VERBOSE);
  const apiLogEnabled = Boolean(config.CONTROL_PLANE_API_LOG);
  const apiLogHeartbeat = Boolean(config.CONTROL_PLANE_API_LOG_HEARTBEAT);
  const requestLogger = createRequestLogger({ enabled: apiLogEnabled, skipHeartbeat: !apiLogHeartbeat });
  const cognitoEnabled = Boolean(cognitoPoolId && cognitoClientId);
  const authIntegration = createAuthIntegration(config);
  const authServiceEnabled = Boolean(authIntegration && authIntegration.enabled);
  const authFacade = cognitoEnabled && !authServiceEnabled
    ? createAuthFacade({
      provider: "cognito",
      region: config.AWS_REGION,
      defaultUserPoolId: cognitoPoolId,
      clientId: cognitoClientId,
      clientSecret: cognitoClientSecret,
    })
    : null;

  async function verifyCognito(req, res) {
    if (!authFacade) return false;
    req.cookies = parseCookies(req);
    const expressRes = {
      status(code) {
        res.statusCode = Number(code) || 500;
        return this;
      },
      json(obj) {
        if (res.writableEnded) return this;
        sendJson(res, res.statusCode || 200, obj || {});
        return this;
      },
      send(payload) {
        if (res.writableEnded) return this;
        const data = payload == null ? "" : String(payload);
        res.statusCode = res.statusCode || 200;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.setHeader("Content-Length", Buffer.byteLength(data));
        res.end(data);
        return this;
      },
      redirect(location) {
        if (res.writableEnded) return this;
        res.statusCode = res.statusCode && res.statusCode >= 300 && res.statusCode < 400 ? res.statusCode : 302;
        res.setHeader("Location", String(location || "/"));
        res.end();
        return this;
      },
    };
    return new Promise((resolve) => {
      authFacade.verifyToken(req, expressRes, () => {
        try {
          const claims = (req.auth && req.auth.claims) || {};
          const groups = Array.isArray(req.auth && req.auth.groups) ? req.auth.groups : [];
          if (authVerbose) {
            // eslint-disable-next-line no-console
            console.log(
              `[auth] verify ok sub=${claims.sub || "-"} username=${claims.username || claims["cognito:username"] || "-"} email=${claims.email || "-"} groups=${JSON.stringify(groups)}`,
            );
          }
        } catch {}
        resolve(true);
      });
      if (res.writableEnded) resolve(false);
    });
  }

  async function verifyCognitoAccessToken(accessToken) {
    if (!authFacade || !accessToken) return null;
    const mockReq = {
      headers: { authorization: `Bearer ${accessToken}` },
      cookies: {},
    };
    const mockRes = {
      statusCode: 200,
      writableEnded: false,
      setHeader() {},
      end() {
        this.writableEnded = true;
      },
    };
    return new Promise((resolve) => {
      authFacade.verifyToken(mockReq, mockRes, () => resolve(mockReq.auth || null));
      if (mockRes.writableEnded) resolve(null);
    });
  }

  function hasRequiredGroup(groups) {
    const normalized = Array.isArray(groups) ? groups.map((g) => String(g).toUpperCase()) : [];
    return normalized.includes(cognitoAdminGroup);
  }

  function requireAdminGroup(req, res) {
    const groups = Array.isArray(req.auth && req.auth.groups) ? req.auth.groups : [];
    const normalized = groups.map((g) => String(g).toUpperCase());
    if (authVerbose) {
      // eslint-disable-next-line no-console
      console.log(
        `[auth] group check required=${cognitoAdminGroup} token_groups=${JSON.stringify(groups)} normalized=${JSON.stringify(normalized)}`,
      );
    }
    if (!hasRequiredGroup(groups)) {
      sendJson(res, 403, { error: "forbidden" });
      return false;
    }
    return true;
  }

  async function authorizeUiRequest(req, res) {
    if (bearerMatchesSecret(req, integrationToken)) {
      req.portalUserId = "integration-stat";
      return true;
    }
    if (authServiceEnabled) {
      return authIntegration.authorizeUiRequest(req, res);
    }
    if (cognitoEnabled) {
      const ok = await verifyCognito(req, res);
      if (!ok) return false;
      if (!requireAdminGroup(req, res)) return false;
      req.portalUserId = portalUserIdFromRequest(req);
      return true;
    }
    // Legacy bearer fallback. Both tokens may be unset — in that case nothing is
    // authorized here (a missing token must never compare equal to a missing config).
    const token = getBearerToken(req);
    const accepted = [debugToken, uiToken].filter((t) => typeof t === "string" && t.length > 0);
    if (!token || !accepted.includes(token)) {
      sendJson(res, 401, { error: "unauthorized" });
      return false;
    }
    req.portalUserId = "legacy-operator";
    return true;
  }

  function portalUserIdFromRequest(req) {
    const claims = req.auth && req.auth.claims ? req.auth.claims : {};
    if (claims.sub) return String(claims.sub);
    if (claims.username) return String(claims.username);
    if (claims["cognito:username"]) return String(claims["cognito:username"]);
    return "anonymous";
  }

  function buildPortalAuthSession(profile, groups) {
    const id = String(profile.sub || profile.username || profile.preferred_username || profile.email || "anonymous");
    return {
      ok: true,
      plane_version: getPlaneVersion(),
      user: {
        id,
        display_name: profile.display_name || profile.name || profile.username || id,
        email: profile.email || null,
        username: profile.username || null,
        preferred_username: profile.preferred_username || null,
        name: profile.name || null,
        groups: Array.isArray(groups) ? groups : [],
      },
      scope: {
        environments: ["*"],
        products: ["*"],
      },
    };
  }

  const store = new Store({
    deadTimeoutMs,
    cleanupTimeoutMs,
    metricCpuThreshold,
    metricMemThreshold,
    stateFile,
    flushIntervalMs: stateFlushMs,
    controlTokenTtlSeconds,
    controlTokenRotateBeforeSeconds,
    serverLogMaxLines: Math.max(200, Number(config.CONTROL_PLANE_SERVER_LOG_MAX_LINES || 2000)),
    jobRetentionMax: config.CONTROL_PLANE_JOB_RETENTION_MAX,
    jobRetentionMs: config.CONTROL_PLANE_JOB_RETENTION_MS,
    jobLogMaxChars: config.CONTROL_PLANE_JOB_LOG_MAX_CHARS,
    agentApiBaseUrl: config.CONTROL_PLANE_AGENT_API_BASE_URL,
  });
  if (store.agentApiBaseUrl) {
    console.log(`[agent-download] assignment artifact URLs use ${store.agentApiBaseUrl}`);
  }
  store.loadFromDisk();
  store.pruneJobs();

  const commandsBucket = String(config.CONTROL_PLANE_COMMANDS_S3_BUCKET || "").trim() || null;
  const commandsRegion =
    String(config.CONTROL_PLANE_COMMANDS_S3_REGION || config.AWS_REGION || "us-east-1").trim() || "us-east-1";
  let commandsS3Client = null;
  if (commandsBucket) {
    commandsS3Client = new S3Client({ region: commandsRegion });
  }
  const packageCatalog = createCommandsCatalog(config, commandsS3Client);
  const scriptUploads = createScriptUploadsStore(config, commandsS3Client);
  const scriptUploadsMaxBytes = Math.max(1024, Number(config.CONTROL_PLANE_SCRIPT_UPLOADS_MAX_BYTES || 20 * 1024 * 1024));

  const installatorBucket = String(config.CONTROL_PLANE_INSTALLATOR_DATA_S3_BUCKET || "").trim() || null;
  const installatorPrefix = String(config.CONTROL_PLANE_INSTALLATOR_DATA_S3_PREFIX || "versions").trim() || "versions";
  const installatorRegion =
    String(config.CONTROL_PLANE_INSTALLATOR_DATA_S3_REGION || config.AWS_REGION || "us-east-1").trim() || "us-east-1";
  let installatorS3Client = null;
  if (installatorBucket) {
    installatorS3Client = new S3Client({ region: installatorRegion });
  }
  const installatorVersions = createInstallatorVersionsStore({
    s3Client: installatorS3Client,
    bucket: installatorBucket,
    prefix: installatorPrefix,
    cacheMs: config.CONTROL_PLANE_INSTALLATOR_DATA_CACHE_MS,
  });

  const modelsBucket = String(config.CONTROL_PLANE_MODELS_S3_BUCKET || "").trim() || null;
  const modelsPrefix = String(config.CONTROL_PLANE_MODELS_S3_PREFIX || "models").trim() || "models";
  const modelsRegion =
    String(config.CONTROL_PLANE_MODELS_S3_REGION || config.AWS_REGION || "us-east-1").trim() || "us-east-1";
  let modelsS3Client = null;
  if (modelsBucket) {
    modelsS3Client =
      modelsBucket === installatorBucket && modelsRegion === installatorRegion
        ? installatorS3Client
        : new S3Client({ region: modelsRegion });
  }
  const modelsStore = createModelsStore({
    s3Client: modelsS3Client,
    bucket: modelsBucket,
    prefix: modelsPrefix,
    cacheMs: config.CONTROL_PLANE_MODELS_CACHE_MS,
  });
  const catalogFiles = createCatalogFilesStore(config);

  const logsBucket = String(config.CONTROL_PLANE_LOGS_S3_BUCKET || "").trim() || null;
  const logsRegion = (config.CONTROL_PLANE_LOGS_S3_REGION || config.AWS_REGION || "us-east-1").trim();
  const logsPrefix = config.CONTROL_PLANE_LOGS_S3_PREFIX.replace(/^\/+|\/+$/g, "");
  const logUploadMaxPayloadBytes = Math.max(128 * 1024, Number(config.CONTROL_PLANE_LOG_UPLOAD_MAX_PAYLOAD_BYTES || 2 * 1024 * 1024));
  const logUploadMaxInflight = Math.max(1, Number(config.CONTROL_PLANE_LOG_UPLOAD_MAX_INFLIGHT || 2));
  let logUploadInflight = 0;

  const originalConsole = {
    log: console.log.bind(console),
    info: console.info.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
  };
  function formatConsoleArgs(args) {
    return args
      .map((a) => {
        if (typeof a === "string") return a;
        try {
          return JSON.stringify(a);
        } catch {
          return String(a);
        }
      })
      .join(" ");
  }
  console.log = (...args) => {
    store.recordServerLogLine("info", formatConsoleArgs(args));
    originalConsole.log(...args);
  };
  console.info = (...args) => {
    store.recordServerLogLine("info", formatConsoleArgs(args));
    originalConsole.info(...args);
  };
  console.warn = (...args) => {
    store.recordServerLogLine("warn", formatConsoleArgs(args));
    originalConsole.warn(...args);
  };
  console.error = (...args) => {
    store.recordServerLogLine("error", formatConsoleArgs(args));
    originalConsole.error(...args);
  };

  let logsS3Client = null;
  if (logsBucket) {
    logsS3Client = new S3Client({ region: logsRegion });
  }

  async function streamToBuffer(stream) {
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
  }

  function tailLinesFromBuffer(buf, lineCount) {
    const s = buf.toString("utf8");
    const lines = s.split(/\r?\n/);
    if (lines.length && lines[lines.length - 1] === "") lines.pop();
    if (lines.length <= lineCount) return lines.join("\n");
    return lines.slice(-lineCount).join("\n");
  }

  function respondLogPayload(res, fmt, payload, textBody) {
    setNoStoreHeaders(res);
    if (fmt === "json") return sendJson(res, 200, payload);
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    if (payload.s3_key) res.setHeader("X-Log-S3-Key", payload.s3_key);
    if (typeof payload.truncated_bytes === "boolean") res.setHeader("X-Log-Truncated", payload.truncated_bytes ? "true" : "false");
    if (payload.lines != null) res.setHeader("X-Log-Preview-Lines", String(payload.lines));
    res.end(textBody);
  }
  const publicDir = path.resolve(__dirname, "..", "public");
  const portalDir = path.resolve(publicDir, "portal");

  function servePublicFile(res, relativePath) {
    const requestedPath = String(relativePath || "").replace(/^\/+/, "");
    const filePath = path.resolve(publicDir, requestedPath);
    const normalizedPublicRoot = publicDir + path.sep;
    if (filePath !== publicDir && !filePath.startsWith(normalizedPublicRoot)) {
      return sendJson(res, 404, { error: "not_found" });
    }
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      return sendJson(res, 404, { error: "not_found" });
    }
    const data = fs.readFileSync(filePath);
    return sendBytes(res, 200, getContentType(filePath), data);
  }

  function servePortalSpa(res, subPath) {
    const rel = String(subPath || "").replace(/^\/+/, "");
    if (rel && !rel.includes("..")) {
      const assetPath = path.resolve(portalDir, rel);
      const portalRoot = portalDir + path.sep;
      if (assetPath.startsWith(portalRoot) && fs.existsSync(assetPath) && fs.statSync(assetPath).isFile()) {
        const data = fs.readFileSync(assetPath);
        return sendBytes(res, 200, getContentType(assetPath), data);
      }
    }
    const indexPath = path.join(portalDir, "index.html");
    if (!fs.existsSync(indexPath)) {
      return sendJson(res, 503, { error: "portal_not_built", message: "Run npm run build in control-plane/portal" });
    }
    const data = fs.readFileSync(indexPath);
    return sendBytes(res, 200, "text/html; charset=utf-8", data);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method || "").toUpperCase();
      const url = new URL(req.url, `http://${host}:${port}`);
      const pathname = url.pathname;
      requestLogger.attach(res, { method, pathname, search: url.search });

      const corsOk = applyCorsHeaders(req, res, corsOrigins);
      if (method === "OPTIONS") {
        res.statusCode = corsOk ? 204 : 404;
        return res.end();
      }

      if (method === "GET" && pathname === "/health") {
        return sendJson(res, 200, {
          status: "ok",
          service: "control-plane",
          version: getPlaneVersion(),
          uptime: { seconds: process.uptime() },
          time: new Date().toISOString(),
          auth: {
            mode: authServiceEnabled ? "auth-service" : cognitoEnabled ? "cognito" : "token",
          },
          // config: {
          //   safe: config.safe(),
          //   trace: config.trace(),
          // },
        });
      }

      if (authServiceEnabled && (pathname === "/auth" || pathname.startsWith("/auth/"))) {
        return authIntegration.handleAuthRequest(req, res);
      }

      if (cognitoEnabled && method === "POST" && pathname === "/auth/login") {
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const username = String(payload.username || "").trim();
        const password = String(payload.password || "");
        if (!username || !password) return sendJson(res, 400, { ok: false, error: "username_and_password_required" });
        try {
          const tokens = await authFacade.login({ username, password });
          const authFromToken = await verifyCognitoAccessToken(tokens.accessToken || "");
          const groups = Array.isArray(authFromToken && authFromToken.groups) ? authFromToken.groups : [];
          if (!hasRequiredGroup(groups)) {
            return sendJson(res, 403, { ok: false, error: "forbidden" });
          }
          appendSetCookie(res, cookieLine("accessToken", tokens.accessToken || "", { secure: cognitoCookieSecure, maxAge: tokens.expiresIn || 3600 }));
          appendSetCookie(res, cookieLine("idToken", tokens.idToken || "", { secure: cognitoCookieSecure, maxAge: tokens.expiresIn || 3600 }));
          appendSetCookie(res, cookieLine("refreshToken", tokens.refreshToken || "", { secure: cognitoCookieSecure, maxAge: 30 * 24 * 3600 }));
          return sendJson(res, 200, { ok: true });
        } catch (e) {
          return sendJson(res, 401, { ok: false, error: e && e.message ? e.message : "login_failed" });
        }
      }

      if (cognitoEnabled && method === "POST" && pathname === "/auth/refresh") {
        req.cookies = parseCookies(req);
        const refreshToken = req.cookies.refreshToken || null;
        if (!refreshToken) return sendJson(res, 401, { ok: false, error: "missing_refresh_token" });
        try {
          const tokens = await authFacade.refresh({ refreshToken });
          appendSetCookie(res, cookieLine("accessToken", tokens.accessToken || "", { secure: cognitoCookieSecure, maxAge: tokens.expiresIn || 3600 }));
          appendSetCookie(res, cookieLine("idToken", tokens.idToken || "", { secure: cognitoCookieSecure, maxAge: tokens.expiresIn || 3600 }));
          return sendJson(res, 200, { ok: true });
        } catch (e) {
          return sendJson(res, 401, { ok: false, error: e && e.message ? e.message : "refresh_failed" });
        }
      }

      if (cognitoEnabled && method === "POST" && pathname === "/auth/logout") {
        appendSetCookie(res, cookieLine("accessToken", "", { secure: cognitoCookieSecure, maxAge: 0 }));
        appendSetCookie(res, cookieLine("idToken", "", { secure: cognitoCookieSecure, maxAge: 0 }));
        appendSetCookie(res, cookieLine("refreshToken", "", { secure: cognitoCookieSecure, maxAge: 0 }));
        return sendJson(res, 200, { ok: true });
      }

      if (cognitoEnabled && method === "GET" && pathname === "/auth/me") {
        const ok = await verifyCognito(req, res);
        if (!ok) return;
        if (!requireAdminGroup(req, res)) return;
        const claims = (req.auth && req.auth.claims) || {};
        const accessToken = (req.cookies && req.cookies.accessToken) || getBearerToken(req) || null;
        let userAttrs = {};
        try {
          if (!claims.preferred_username && !claims.name && !claims.email) {
            userAttrs = await authFacade.getUserAttributes(accessToken);
          }
        } catch (e) {
          // eslint-disable-next-line no-console
          console.warn("[auth] cognito GetUser fallback failed:", e && e.message ? e.message : e);
        }
        const profile = authFacade.buildUserProfile({
          claims,
          attributes: userAttrs,
          groups: Array.isArray(req.auth && req.auth.groups) ? req.auth.groups : [],
        });
        profile.sub = claims.sub || null;
        if (authVerbose) {
          // eslint-disable-next-line no-console
          console.log(
            `[auth] /auth/me user sub=${claims.sub || "-"} username=${profile.username || "-"} preferred_username=${profile.preferred_username || "-"} name=${profile.name || "-"} email=${profile.email || "-"} display_name=${profile.display_name} groups=${JSON.stringify(profile.groups || [])}`,
          );
        }
        return sendJson(res, 200, buildPortalAuthSession(profile, profile.groups || []));
      }

      if (isS3FilesApiPath(pathname)) {
        if (!(await authorizeUiRequest(req, res))) return;
        const origin = String(config.S3_FILES_ORIGIN || "").trim();
        return proxyS3FilesRequest(req, res, origin, { sendJson });
      }

      if (method === "POST" && pathname === "/api/v1/agents/enroll") {
        const token = getBearerToken(req);
        if (token !== bootstrapToken) return sendJson(res, 401, { error: "unauthorized" });
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const result = store.enroll(payload, requestClientIpv4(req));
        return sendJson(res, 200, result);
      }

      const hbMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/heartbeat$/);
      if (method === "POST" && hbMatch) {
        const token = getBearerToken(req);
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const result = store.heartbeat(hbMatch[1], payload, token, requestClientIpv4(req));
        return sendJson(res, 200, result);
      }

      const sleepCheckMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/sleep-check$/);
      if (method === "POST" && sleepCheckMatch) {
        const agentIdPath = decodeURIComponent(sleepCheckMatch[1]);
        const token = getBearerToken(req);
        const tokenCheck = store.validateControlToken(token, agentIdPath);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const result = store.sleepCheck(agentIdPath, payload);
        if (tokenCheck.expires_at) {
          const expMs = Date.parse(tokenCheck.expires_at);
          const rotateBeforeMs = controlTokenRotateBeforeSeconds * 1000;
          if (!Number.isNaN(expMs) && expMs - Date.now() <= rotateBeforeMs) {
            const rotated = store.issueControlToken(agentIdPath);
            result.control_token = rotated.control_token;
            result.control_token_expires_at = rotated.control_token_expires_at;
          }
        }
        return sendJson(res, 200, result);
      }

      const assignmentsMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/assignments$/);
      if (method === "GET" && assignmentsMatch) {
        const agentIdPath = decodeURIComponent(assignmentsMatch[1]);
        const token = getBearerToken(req);
        const tokenCheck = store.validateControlToken(token, agentIdPath);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        const data = store.getAssignmentsForAgent(agentIdPath);
        const resp = { ...data, desired_tags_revision: 0 };
        if (Array.isArray(resp.pending_jobs) && resp.pending_jobs.length) {
          // eslint-disable-next-line no-console
          console.log(
            `[assignments] agent=${agentIdPath} returning ${resp.pending_jobs.length} job(s): ${resp.pending_jobs.map((j) => j.job_id).join(", ")}`,
          );
        }
        if (tokenCheck.expires_at) {
          const expMs = Date.parse(tokenCheck.expires_at);
          const rotateBeforeMs = controlTokenRotateBeforeSeconds * 1000;
          if (!Number.isNaN(expMs) && expMs - Date.now() <= rotateBeforeMs) {
            const rotated = store.issueControlToken(agentIdPath);
            resp.control_token = rotated.control_token;
            resp.control_token_expires_at = rotated.control_token_expires_at;
          }
        }
        return sendJson(res, 200, resp);
      }

      const smokeFixtureMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/fixtures\/package-command-smoke\.zip$/);
      if (method === "GET" && smokeFixtureMatch) {
        const agentIdPath = decodeURIComponent(smokeFixtureMatch[1]);
        const token = getBearerToken(req);
        const tokenCheck = store.validateControlToken(token, agentIdPath);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        const zipPath = path.join(__dirname, "..", "..", "fixtures", "package-command-smoke.zip");
        if (!fs.existsSync(zipPath)) return sendJson(res, 404, { error: "fixture_missing", path: zipPath });
        const buf = fs.readFileSync(zipPath);
        // eslint-disable-next-line no-console
        console.log(`[fixtures] package-command-smoke.zip agent=${agentIdPath} bytes=${buf.length}`);
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/zip");
        res.setHeader("Content-Length", buf.length);
        return res.end(buf);
      }

      if (method === "POST" && pathname === "/api/v1/jobs") {
        if (!(await authorizeUiRequest(req, res))) return;
        try {
          const raw = await readRequestBody(req, 2 * 1024 * 1024);
          const payload = raw ? JSON.parse(raw) : {};
          const result = store.createJob(payload);
          return sendJson(res, 201, result);
        } catch (e) {
          const code = e && e.message ? String(e.message) : "invalid_request";
          return sendJson(res, 400, { error: code });
        }
      }

      const jobStateMatch = pathname.match(/^\/api\/v1\/jobs\/([^/]+)\/state$/);
      if (method === "POST" && jobStateMatch) {
        const jobId = decodeURIComponent(jobStateMatch[1]);
        const token = getBearerToken(req);
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const agentId = String(payload.agent_id || "").trim();
        const tokenCheck = store.validateControlToken(token, agentId);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        try {
          store.appendJobState(jobId, agentId, payload.state, payload.detail, payload.ts);
          return sendJson(res, 200, { ok: true });
        } catch (e) {
          return sendJson(res, 400, { error: e && e.message ? e.message : "invalid" });
        }
      }

      const jobLogsMatch = pathname.match(/^\/api\/v1\/jobs\/([^/]+)\/logs$/);
      if (method === "POST" && jobLogsMatch) {
        const jobId = decodeURIComponent(jobLogsMatch[1]);
        const token = getBearerToken(req);
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const agentId = String(payload.agent_id || "").trim();
        const tokenCheck = store.validateControlToken(token, agentId);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        try {
          store.appendJobLog(jobId, agentId, payload);
          return sendJson(res, 200, { ok: true });
        } catch (e) {
          return sendJson(res, 400, { error: e && e.message ? e.message : "invalid" });
        }
      }

      const jobProgressMatch = pathname.match(/^\/api\/v1\/jobs\/([^/]+)\/progress$/);
      if (method === "POST" && jobProgressMatch) {
        const jobId = decodeURIComponent(jobProgressMatch[1]);
        const token = getBearerToken(req);
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const agentId = String(payload.agent_id || "").trim();
        const tokenCheck = store.validateControlToken(token, agentId);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        try {
          store.setJobProgress(jobId, agentId, payload);
          return sendJson(res, 200, { ok: true });
        } catch (e) {
          return sendJson(res, 400, { error: e && e.message ? e.message : "invalid" });
        }
      }

      const jobResultMatch = pathname.match(/^\/api\/v1\/jobs\/([^/]+)\/result$/);
      if (method === "POST" && jobResultMatch) {
        const jobId = decodeURIComponent(jobResultMatch[1]);
        const token = getBearerToken(req);
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const agentId = String(payload.agent_id || "").trim();
        const tokenCheck = store.validateControlToken(token, agentId);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        try {
          store.finishJob(jobId, agentId, payload);
          return sendJson(res, 200, { ok: true });
        } catch (e) {
          return sendJson(res, 400, { error: e && e.message ? e.message : "invalid" });
        }
      }

      // Operator-initiated cancel (portal UI, not agent). See Store.requestJobCancel for the
      // queued-vs-in-flight distinction: a queued job is finalized right away, an in-flight one
      // only gets flagged and waits for the agent's own POST .../result to confirm.
      const jobCancelMatch = pathname.match(/^\/api\/v1\/jobs\/([^/]+)\/cancel$/);
      if (method === "POST" && jobCancelMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const jobId = decodeURIComponent(jobCancelMatch[1]);
        try {
          const result = store.requestJobCancel(jobId);
          // eslint-disable-next-line no-console
          console.log(
            `[jobs] ${jobId} cancel requested by operator -> status=${result.status} pending_agent_confirmation=${result.pending_agent_confirmation}`,
          );
          return sendJson(res, 200, result);
        } catch (e) {
          const msg = e && e.message ? e.message : "invalid";
          const code = msg === "unknown_job" ? 404 : msg === "job_already_terminal" ? 409 : 400;
          return sendJson(res, code, { error: msg, job_id: jobId });
        }
      }

      // Agent reports the operator's "defer" (postpone) choice — requeues rather than ending the
      // job. See Store.deferJob.
      const jobDeferMatch = pathname.match(/^\/api\/v1\/jobs\/([^/]+)\/defer$/);
      if (method === "POST" && jobDeferMatch) {
        const jobId = decodeURIComponent(jobDeferMatch[1]);
        const token = getBearerToken(req);
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const agentId = String(payload.agent_id || "").trim();
        const tokenCheck = store.validateControlToken(token, agentId);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        try {
          const result = store.deferJob(jobId, agentId, payload.minutes);
          return sendJson(res, 200, result);
        } catch (e) {
          return sendJson(res, 400, { error: e && e.message ? e.message : "invalid" });
        }
      }

      // Operator or DevOps says "don't wait out the snooze" on a deferred (queued, retry_after
      // in the future) job. See Store.runJobNow. Two legitimate callers, both accepted here:
      // a DevOps operator via the portal (Cognito/UI token), or the local operator via agent-ui,
      // which proxies this same endpoint through agent-service using the agent's own
      // control_token — scoped to just that agent's own jobs (validateControlToken ties the
      // token to one agent_id, and Store.runJobNow rejects a mismatch), never a way for one host
      // to reach into another's queue.
      const jobRunNowMatch = pathname.match(/^\/api\/v1\/jobs\/([^/]+)\/run-now$/);
      if (method === "POST" && jobRunNowMatch) {
        const jobId = decodeURIComponent(jobRunNowMatch[1]);
        const token = getBearerToken(req);
        const raw = await readRequestBody(req);
        let agentIdFromBody = "";
        try {
          const parsed = raw ? JSON.parse(raw) : {};
          agentIdFromBody = String(parsed.agent_id || "").trim();
        } catch {
          /* malformed body just means "not the agent path" — fall through to UI auth */
        }
        const asAgent = agentIdFromBody ? store.validateControlToken(token, agentIdFromBody) : { ok: false };
        if (!asAgent.ok) {
          if (!(await authorizeUiRequest(req, res))) return;
        }
        try {
          const result = store.runJobNow(jobId, asAgent.ok ? agentIdFromBody : null);
          return sendJson(res, 200, result);
        } catch (e) {
          const msg = e && e.message ? e.message : "invalid";
          const code =
            msg === "unknown_job" ? 404 : msg === "job_already_terminal" ? 409 : msg === "job_agent_mismatch" ? 403 : 400;
          return sendJson(res, code, { error: msg, job_id: jobId });
        }
      }

      if (method === "GET" && pathname === "/api/v1/debug/jobs") {
        if (!debugRoutesEnabled) return sendJson(res, 404, { error: "debug_routes_disabled" });
        const token = getBearerToken(req);
        if (!token || token !== debugToken) return sendJson(res, 401, { error: "unauthorized" });
        const limit = Number(url.searchParams.get("limit") || 50);
        const jobs = store.getJobsListForDebug(limit).map((j) => publicJobSnapshot(j)).filter(Boolean);
        return sendJson(res, 200, { jobs, server_time: new Date().toISOString() });
      }

      if (method === "GET" && pathname === "/api/v1/ui/jobs") {
        if (!(await authorizeUiRequest(req, res))) return;
        const limit = Number(url.searchParams.get("limit") || 50);
        const jobs = store.getJobsListForDebug(limit).map((j) => publicJobSnapshot(j)).filter(Boolean);
        return sendJson(res, 200, { jobs, server_time: new Date().toISOString() });
      }

      const uiJobDetailMatch = pathname.match(/^\/api\/v1\/ui\/jobs\/([^/]+)$/);
      if (method === "GET" && uiJobDetailMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const jobId = decodeURIComponent(uiJobDetailMatch[1]);
        const job = store.getJob(jobId);
        if (!job) return sendJson(res, 404, { error: "unknown_job", job_id: jobId });
        return sendJson(res, 200, { job: publicJobSnapshot(job), server_time: new Date().toISOString() });
      }

      const uiAgentJobsMatch = pathname.match(/^\/api\/v1\/ui\/agents\/([^/]+)\/jobs$/);
      if (method === "GET" && uiAgentJobsMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const agentId = decodeURIComponent(uiAgentJobsMatch[1]);
        const limit = Number(url.searchParams.get("limit") || 50);
        const full =
          String(url.searchParams.get("full") || "").toLowerCase() === "1" ||
          String(url.searchParams.get("full") || "").toLowerCase() === "true";
        const jobs = store.getJobsForAgent(agentId, limit);
        const out = full ? jobs.map((j) => publicJobSnapshot(j)) : jobs.map((j) => summarizeJobForHostPanel(j));
        return sendJson(res, 200, { agent_id: agentId, jobs: out, server_time: new Date().toISOString() });
      }

      if (method === "GET" && pathname === "/api/v1/fixtures/package-command-smoke/meta") {
        if (!(await authorizeUiRequest(req, res))) return;
        const zipPath = path.join(__dirname, "..", "..", "fixtures", "package-command-smoke.zip");
        if (!fs.existsSync(zipPath)) return sendJson(res, 404, { error: "fixture_missing", path: zipPath });
        const buf = fs.readFileSync(zipPath);
        const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
        return sendJson(res, 200, {
          command_ref: "smoke/hello",
          package_key: "smoke",
          package_version: "1.0.0",
          entry_relative_path: "hello.bat",
          entry_kind: "bat_cmd",
          sha256,
          size_bytes: buf.length,
        });
      }

      if (method === "GET" && pathname === "/api/v1/packages") {
        if (!(await authorizeUiRequest(req, res))) return;
        const ctx = await resolveCommandsCatalogContext(store, packageCatalog, req.url);
        const list = await listPackagesForContext(packageCatalog, ctx);
        const catalogFilter = applyPackageCatalogFilter(list, {
          audience: url.searchParams.get("audience"),
          tag: url.searchParams.get("tag"),
        });
        if (!catalogFilter.ok) return sendJson(res, 400, { error: catalogFilter.error });
        return sendJson(res, 200, {
          commands_root: ctx.commands_root,
          commands_dir: ctx.commands_dir,
          catalog_mode: packageCatalog.mode,
          platform: ctx.platform,
          platforms: ctx.platforms,
          agent_id: ctx.agent_id,
          audience: catalogFilter.audience,
          tag: catalogFilter.tag,
          packages: catalogFilter.packages.map((p) => ({
            package_key: p.package_key,
            kind: p.kind,
            platform: p.platform || ctx.platform || null,
            catalog_scope: p.catalog_scope || null,
            package_version: p.package_version || null,
            install_entries: Array.isArray(p.install_entries) ? p.install_entries : [],
            display_name: p.display_name || p.package_key,
            description: p.description || "",
            tags: Array.isArray(p.tags) ? p.tags : [],
            filename: p.filename || `${p.package_key}.zip`,
          })),
          server_time: new Date().toISOString(),
        });
      }

      if (method === "GET" && pathname === "/api/v1/script-uploads") {
        if (!(await authorizeUiRequest(req, res))) return;
        const uploads = await scriptUploads.listUploads();
        return sendJson(res, 200, {
          mode: scriptUploads.mode,
          root: scriptUploads.describeRoot(),
          uploads,
          server_time: new Date().toISOString(),
        });
      }

      if (method === "POST" && pathname === "/api/v1/script-uploads") {
        if (!(await authorizeUiRequest(req, res))) return;
        const q = new URL(req.url, "http://localhost").searchParams;
        const filename = String(q.get("filename") || "").trim() || "script.bin";
        let body;
        try {
          body = await readRequestBuffer(req, scriptUploadsMaxBytes);
        } catch (e) {
          if (e && e.message === "payload_too_large") {
            return sendJson(res, 413, { error: "payload_too_large", max_bytes: scriptUploadsMaxBytes });
          }
          throw e;
        }
        if (!body || !body.length) return sendJson(res, 400, { error: "empty_body" });
        try {
          const meta = await scriptUploads.createUpload({ filename, body });
          return sendJson(res, 201, { ...meta, server_time: new Date().toISOString() });
        } catch (e) {
          const code = e && e.message ? String(e.message) : "upload_failed";
          const status =
            code === "unsupported_extension" ||
            code === "invalid_filename" ||
            code === "zip_has_no_runnables"
              ? 400
              : 500;
          return sendJson(res, status, { error: code });
        }
      }

      const scriptUploadMatch = pathname.match(/^\/api\/v1\/script-uploads\/([^/]+)$/);
      if (method === "GET" && scriptUploadMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const uploadId = decodeURIComponent(scriptUploadMatch[1]);
        if (!isSafeUploadId(uploadId)) return sendJson(res, 400, { error: "invalid_upload_id" });
        const meta = await scriptUploads.getUpload(uploadId);
        if (!meta) return sendJson(res, 404, { error: "unknown_upload" });
        return sendJson(res, 200, { ...meta, server_time: new Date().toISOString() });
      }

      const scriptUploadPublishMatch = pathname.match(/^\/api\/v1\/script-uploads\/([^/]+)\/publish$/);
      if (method === "POST" && scriptUploadPublishMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const uploadId = decodeURIComponent(scriptUploadPublishMatch[1]);
        if (!isSafeUploadId(uploadId)) return sendJson(res, 400, { error: "invalid_upload_id" });
        let payload = {};
        try {
          const raw = await readRequestBody(req);
          payload = raw ? JSON.parse(raw) : {};
        } catch {
          payload = {};
        }
        const packageKey = String(payload.package_key || "").trim() || undefined;
        const overwrite = payload.overwrite === true;
        const publishPlatform =
          payload.platform != null && String(payload.platform).trim()
            ? String(payload.platform).trim()
            : undefined;
        const packageVersion =
          payload.package_version != null && String(payload.package_version).trim()
            ? String(payload.package_version).trim()
            : undefined;
        const disruptive = payload.disruptive !== false;
        try {
          const published = await scriptUploads.publish({
            uploadId,
            packageKey,
            overwrite,
            platform: publishPlatform,
            packageVersion,
            disruptive,
          });
          if (typeof packageCatalog.invalidateIndex === "function") packageCatalog.invalidateIndex();
          return sendJson(res, 200, {
            ...published,
            suggested_package_key: slugPackageKey(published.package_key),
            artifact_path_suffix_template:
              published.artifact_path_suffix_template ||
              (published.catalog_scope === "cross_platform"
                ? `/api/v1/agents/{agent_id}/command-bundles/${encodeURIComponent(published.package_key)}.zip`
                : `/api/v1/agents/{agent_id}/command-bundles/${encodeURIComponent(published.platform)}/${encodeURIComponent(published.package_key)}.zip`),
            server_time: new Date().toISOString(),
          });
        } catch (e) {
          const code = e && (e.code || e.message) ? String(e.code || e.message) : "publish_failed";
          if (code === "unknown_upload") return sendJson(res, 404, { error: code });
          if (code === "invalid_package_key" || code === "invalid_publish_platform" || code === "zip_has_no_runnables") {
            return sendJson(res, 400, { error: code });
          }
          if (code === "package_exists") return sendJson(res, 409, { error: code });
          return sendJson(res, 500, { error: code });
        }
      }

      const agentScriptUploadMatch = pathname.match(
        /^\/api\/v1\/agents\/([^/]+)\/script-uploads\/([^/]+)\.zip$/,
      );
      if (method === "GET" && agentScriptUploadMatch) {
        const agentIdPath = decodeURIComponent(agentScriptUploadMatch[1]);
        const uploadId = decodeURIComponent(agentScriptUploadMatch[2]);
        const token = getBearerToken(req);
        const tokenCheck = store.validateControlToken(token, agentIdPath);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        if (!isSafeUploadId(uploadId)) return sendJson(res, 400, { error: "invalid_upload_id" });
        const resolved = await scriptUploads.readZip(uploadId);
        if (!resolved) return sendJson(res, 404, { error: "unknown_upload" });
        const buf = resolved.buffer;
        // eslint-disable-next-line no-console
        console.log(
          `[script-uploads] bundle ${uploadId}.zip agent=${agentIdPath} bytes=${buf.length} src=${scriptUploads.mode}`,
        );
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/zip");
        res.setHeader("Content-Length", String(buf.length));
        res.setHeader("X-Content-Sha256", resolved.meta.sha256);
        res.end(buf);
        return;
      }

      const pkgCommandsMatch = pathname.match(/^\/api\/v1\/packages\/([^/]+)\/commands$/);
      if (method === "GET" && pkgCommandsMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const packageKey = decodeURIComponent(pkgCommandsMatch[1]);
        const ctx = await resolveCommandsCatalogContext(store, packageCatalog, req.url);
        const info = await packageCatalog.getPackageCommands(packageKey, ctx.platform);
        if (!info) return sendJson(res, 404, { error: "unknown_package" });
        return sendJson(res, 200, {
          package_key: packageKey,
          platform: ctx.platform,
          catalog_scope: info.catalog_scope || null,
          kind: info.kind,
          package_version: info.package_version || null,
          display_name: info.display_name || packageKey,
          description: info.description || "",
          tags: Array.isArray(info.tags) ? info.tags : [],
          commands: info.commands,
          server_time: new Date().toISOString(),
        });
      }

      const pkgArtifactMetaMatch = pathname.match(/^\/api\/v1\/packages\/([^/]+)\/artifact-meta$/);
      if (method === "GET" && pkgArtifactMetaMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const packageKey = decodeURIComponent(pkgArtifactMetaMatch[1]);
        const ctx = await resolveCommandsCatalogContext(store, packageCatalog, req.url);
        const info = await packageCatalog.getPackageCommands(packageKey, ctx.platform);
        if (!info) return sendJson(res, 404, { error: "unknown_package" });
        if (info.kind !== "zip") {
          return sendJson(res, 400, {
            error: "artifact_zip_required",
            message:
              "This package is a directory listing only. Add commands/<platform>/<name>.zip so the agent can download a bundle.",
          });
        }
        const bundleSuffix =
          info.catalog_scope === "platform" && ctx.platform
            ? `/api/v1/agents/{agent_id}/command-bundles/${encodeURIComponent(ctx.platform)}/${encodeURIComponent(packageKey)}.zip`
            : `/api/v1/agents/{agent_id}/command-bundles/${encodeURIComponent(packageKey)}.zip`;
        return sendJson(res, 200, {
          package_key: packageKey,
          platform: ctx.platform,
          catalog_scope: info.catalog_scope || null,
          kind: "zip",
          package_version: info.package_version || null,
          sha256: info.sha256,
          size_bytes: info.size_bytes,
          artifact_path_suffix_template: bundleSuffix,
          server_time: new Date().toISOString(),
        });
      }

      const commandBundlePlatformMatch = pathname.match(
        /^\/api\/v1\/agents\/([^/]+)\/command-bundles\/([^/]+)\/([^/]+)\.zip$/,
      );
      if (method === "GET" && commandBundlePlatformMatch) {
        const agentIdPath = decodeURIComponent(commandBundlePlatformMatch[1]);
        const platformKey = decodeURIComponent(commandBundlePlatformMatch[2]);
        const packageKey = decodeURIComponent(commandBundlePlatformMatch[3]);
        const token = getBearerToken(req);
        const tokenCheck = store.validateControlToken(token, agentIdPath);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        if (!commandsPlatform.isSafePlatformKey(platformKey)) return sendJson(res, 400, { error: "invalid_platform" });
        if (!commandsCatalog.isSafePackageKey(packageKey)) return sendJson(res, 400, { error: "invalid_package_key" });
        const resolved = await packageCatalog.readPackageZip(packageKey, platformKey);
        if (!resolved) return sendJson(res, 404, { error: "unknown_zip_package" });
        const buf = resolved.buffer;
        // eslint-disable-next-line no-console
        console.log(`[commands] bundle ${platformKey}/${packageKey}.zip agent=${agentIdPath} bytes=${buf.length} src=${packageCatalog.mode}`);
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/zip");
        res.setHeader("Content-Length", buf.length);
        return res.end(buf);
      }

      const commandBundleMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/command-bundles\/([^/]+)\.zip$/);
      if (method === "GET" && commandBundleMatch) {
        const agentIdPath = decodeURIComponent(commandBundleMatch[1]);
        const packageKey = decodeURIComponent(commandBundleMatch[2]);
        const token = getBearerToken(req);
        const tokenCheck = store.validateControlToken(token, agentIdPath);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        if (!commandsCatalog.isSafePackageKey(packageKey)) return sendJson(res, 400, { error: "invalid_package_key" });
        const rec = store.agents.get(agentIdPath);
        const platformKey = commandsPlatform.platformFromHostFacts(rec && rec.host_facts ? rec.host_facts : null);
        const resolved = await packageCatalog.readPackageZip(packageKey, platformKey);
        if (!resolved) return sendJson(res, 404, { error: "unknown_zip_package" });
        const buf = resolved.buffer;
        // eslint-disable-next-line no-console
        console.log(
          `[commands] bundle ${packageKey}.zip scope=${resolved.catalog_scope} platform=${platformKey || "-"} agent=${agentIdPath} bytes=${buf.length} src=${packageCatalog.mode}`,
        );
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/zip");
        res.setHeader("Content-Length", buf.length);
        return res.end(buf);
      }

      const catalogManifestMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/catalog\/manifest$/);
      if (method === "GET" && catalogManifestMatch) {
        const agentIdPath = decodeURIComponent(catalogManifestMatch[1]);
        const token = getBearerToken(req);
        const tokenCheck = store.validateControlToken(token, agentIdPath);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        const root = String(url.searchParams.get("root") || "").trim();
        const prefix = String(url.searchParams.get("prefix") || "");
        try {
          const manifest = await catalogFiles.getManifest(root, prefix);
          // eslint-disable-next-line no-console
          console.log(
            `[catalog] manifest root=${root} prefix=${prefix} files=${manifest.file_count} agent=${agentIdPath}`,
          );
          return sendJson(res, 200, manifest);
        } catch (e) {
          const code = e && (e.code || e.message);
          if (code === "invalid_key" || code === "invalid_root") return sendJson(res, 400, { error: code });
          if (code === "unknown_root" || code === "object_not_found" || code === "catalog_empty") {
            return sendJson(res, 404, { error: code });
          }
          if (code === "catalog_too_large") {
            return sendJson(res, 413, { error: code, max_files: e.maxFiles });
          }
          // eslint-disable-next-line no-console
          console.error(`[catalog] manifest root=${root} prefix=${prefix} failed: ${e && e.message ? e.message : e}`);
          return sendJson(res, 502, {
            error: "catalog_manifest_failed",
            message: e && e.message ? String(e.message) : String(e),
          });
        }
      }

      const catalogObjectMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/catalog\/objects(?:\/([^/]+))?$/);
      if (method === "GET" && catalogObjectMatch) {
        const agentIdPath = decodeURIComponent(catalogObjectMatch[1]);
        const token = getBearerToken(req);
        const tokenCheck = store.validateControlToken(token, agentIdPath);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        const root = String(url.searchParams.get("root") || "").trim();
        const prefix = String(url.searchParams.get("prefix") || "");
        const nameFromPath = catalogObjectMatch[2] ? decodeURIComponent(catalogObjectMatch[2]) : "";
        const name = String(url.searchParams.get("name") || nameFromPath);
        try {
          const obj = await catalogFiles.openObject(root, prefix, name);
          // eslint-disable-next-line no-console
          console.log(
            `[catalog] object root=${root} prefix=${prefix} name=${name} agent=${agentIdPath} bytes=${obj.contentLength || "?"}`,
          );
          return pipeS3BodyToResponse(res, obj);
        } catch (e) {
          const code = e && (e.code || e.message);
          if (code === "invalid_key" || code === "invalid_root") return sendJson(res, 400, { error: code });
          if (code === "unknown_root" || code === "object_not_found") return sendJson(res, 404, { error: code });
          // eslint-disable-next-line no-console
          console.error(
            `[catalog] object root=${root} prefix=${prefix} name=${name} failed: ${e && e.message ? e.message : e}`,
          );
          return sendJson(res, 502, {
            error: "catalog_object_failed",
            message: e && e.message ? String(e.message) : String(e),
          });
        }
      }

      if (method === "GET" && pathname === "/api/v1/installator/versions") {
        if (!(await authorizeUiRequest(req, res))) return;
        if (!installatorVersions.enabled) {
          return sendJson(res, 503, { error: "installator_versions_not_configured" });
        }
        try {
          const versions = await installatorVersions.listVersions();
          return sendJson(res, 200, {
            versions,
            source: installatorVersions.s3Uri(),
            server_time: new Date().toISOString(),
          });
        } catch (e) {
          // eslint-disable-next-line no-console
          console.error(`[installator] listVersions failed: ${e && e.message ? e.message : e}`);
          return sendJson(res, 502, {
            error: "installator_versions_list_failed",
            message: e && e.message ? String(e.message) : String(e),
          });
        }
      }

      const installatorFilesMatch = pathname.match(/^\/api\/v1\/installator\/versions\/([^/]+)\/files$/);
      if (method === "GET" && installatorFilesMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        if (!installatorVersions.enabled) {
          return sendJson(res, 503, { error: "installator_versions_not_configured" });
        }
        const version = decodeURIComponent(installatorFilesMatch[1]);
        if (!isSafeInstallatorVersionName(version)) {
          return sendJson(res, 400, { error: "invalid_version" });
        }
        try {
          const files = await installatorVersions.listVersionFiles(version);
          return sendJson(res, 200, {
            version,
            files,
            source: installatorVersions.s3Uri(),
            server_time: new Date().toISOString(),
          });
        } catch (e) {
          // eslint-disable-next-line no-console
          console.error(`[installator] listVersionFiles ${version} failed: ${e && e.message ? e.message : e}`);
          return sendJson(res, 502, {
            error: "installator_version_files_failed",
            message: e && e.message ? String(e.message) : String(e),
          });
        }
      }

      const installatorArtifactMetaMatch = pathname.match(
        /^\/api\/v1\/installator\/versions\/([^/]+)\/artifact-meta$/,
      );
      if (method === "GET" && installatorArtifactMetaMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        return sendJson(res, 410, {
          error: "artifact_meta_deprecated",
          message:
            "Installator versions are live S3 trees. Use Download version (s3_tree) — agent fetches manifest + objects.",
        });
      }

      const installatorBundleMatch = pathname.match(
        /^\/api\/v1\/agents\/([^/]+)\/installator\/versions\/([^/]+)\/bundle\.zip$/,
      );
      if (method === "GET" && installatorBundleMatch) {
        const agentIdPath = decodeURIComponent(installatorBundleMatch[1]);
        const token = getBearerToken(req);
        const tokenCheck = store.validateControlToken(token, agentIdPath);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        return sendJson(res, 410, {
          error: "bundle_zip_deprecated",
          message: "Use /manifest and /objects/{file} for live S3 version sync.",
        });
      }

      const installatorManifestMatch = pathname.match(
        /^\/api\/v1\/agents\/([^/]+)\/installator\/versions\/([^/]+)\/manifest$/,
      );
      if (method === "GET" && installatorManifestMatch) {
        const agentIdPath = decodeURIComponent(installatorManifestMatch[1]);
        const version = decodeURIComponent(installatorManifestMatch[2]);
        const token = getBearerToken(req);
        const tokenCheck = store.validateControlToken(token, agentIdPath);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        if (!installatorVersions.enabled) {
          return sendJson(res, 503, { error: "installator_versions_not_configured" });
        }
        if (!isSafeInstallatorVersionName(version)) {
          return sendJson(res, 400, { error: "invalid_version" });
        }
        try {
          const manifest = await installatorVersions.getVersionManifest(version);
          return sendJson(res, 200, {
            ...manifest,
            server_time: new Date().toISOString(),
          });
        } catch (e) {
          if (e && (e.code === "version_empty" || e.message === "version_empty")) {
            return sendJson(res, 404, { error: "version_empty", version });
          }
          // eslint-disable-next-line no-console
          console.error(`[installator] manifest ${version} failed: ${e && e.message ? e.message : e}`);
          return sendJson(res, 502, {
            error: "installator_version_manifest_failed",
            message: e && e.message ? String(e.message) : String(e),
          });
        }
      }

      const installatorObjectMatch = pathname.match(
        /^\/api\/v1\/agents\/([^/]+)\/installator\/versions\/([^/]+)\/objects\/([^/]+)$/,
      );
      if (method === "GET" && installatorObjectMatch) {
        const agentIdPath = decodeURIComponent(installatorObjectMatch[1]);
        const version = decodeURIComponent(installatorObjectMatch[2]);
        const fileName = decodeURIComponent(installatorObjectMatch[3]);
        const token = getBearerToken(req);
        const tokenCheck = store.validateControlToken(token, agentIdPath);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        if (!installatorVersions.enabled) {
          return sendJson(res, 503, { error: "installator_versions_not_configured" });
        }
        if (!isSafeInstallatorVersionName(version)) {
          return sendJson(res, 400, { error: "invalid_version" });
        }
        if (!isSafeInstallatorObjectBasename(fileName)) {
          return sendJson(res, 400, { error: "invalid_object" });
        }
        try {
          const obj = await installatorVersions.openVersionObject(version, fileName);
          // eslint-disable-next-line no-console
          console.log(
            `[installator] object ${version}/${fileName} agent=${agentIdPath} bytes=${obj.contentLength || "?"} src=${installatorVersions.s3Uri()}`,
          );
          return pipeS3BodyToResponse(res, obj);
        } catch (e) {
          if (e && (e.code === "object_not_found" || e.message === "object_not_found")) {
            return sendJson(res, 404, { error: "object_not_found", version, file: fileName });
          }
          // eslint-disable-next-line no-console
          console.error(`[installator] object ${version}/${fileName} failed: ${e && e.message ? e.message : e}`);
          return sendJson(res, 502, {
            error: "installator_version_object_failed",
            message: e && e.message ? String(e.message) : String(e),
          });
        }
      }

      if (method === "GET" && pathname === "/api/v1/installator/models") {
        if (!(await authorizeUiRequest(req, res))) return;
        if (!modelsStore.enabled) {
          return sendJson(res, 503, { error: "models_not_configured" });
        }
        try {
          const models = await modelsStore.listModels();
          return sendJson(res, 200, {
            models,
            source: modelsStore.s3Uri(),
            server_time: new Date().toISOString(),
          });
        } catch (e) {
          // eslint-disable-next-line no-console
          console.error(`[models] listModels failed: ${e && e.message ? e.message : e}`);
          return sendJson(res, 502, {
            error: "models_list_failed",
            message: e && e.message ? String(e.message) : String(e),
          });
        }
      }

      const modelFilesMatch = pathname.match(/^\/api\/v1\/installator\/models\/([^/]+)\/files$/);
      if (method === "GET" && modelFilesMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        if (!modelsStore.enabled) {
          return sendJson(res, 503, { error: "models_not_configured" });
        }
        const modelName = decodeURIComponent(modelFilesMatch[1]);
        if (!isSafeModelName(modelName)) {
          return sendJson(res, 400, { error: "invalid_model" });
        }
        try {
          const files = await modelsStore.listModelFiles(modelName);
          return sendJson(res, 200, {
            model: modelName,
            files,
            source: modelsStore.s3Uri(),
            server_time: new Date().toISOString(),
          });
        } catch (e) {
          // eslint-disable-next-line no-console
          console.error(`[models] listModelFiles ${modelName} failed: ${e && e.message ? e.message : e}`);
          return sendJson(res, 502, {
            error: "model_files_failed",
            message: e && e.message ? String(e.message) : String(e),
          });
        }
      }

      const modelManifestMatch = pathname.match(
        /^\/api\/v1\/agents\/([^/]+)\/installator\/models\/([^/]+)\/manifest$/,
      );
      if (method === "GET" && modelManifestMatch) {
        const agentIdPath = decodeURIComponent(modelManifestMatch[1]);
        const modelName = decodeURIComponent(modelManifestMatch[2]);
        const token = getBearerToken(req);
        const tokenCheck = store.validateControlToken(token, agentIdPath);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        if (!modelsStore.enabled) {
          return sendJson(res, 503, { error: "models_not_configured" });
        }
        if (!isSafeModelName(modelName)) {
          return sendJson(res, 400, { error: "invalid_model" });
        }
        try {
          const manifest = await modelsStore.getModelManifest(modelName);
          return sendJson(res, 200, {
            ...manifest,
            server_time: new Date().toISOString(),
          });
        } catch (e) {
          if (e && (e.code === "model_empty" || e.message === "model_empty")) {
            return sendJson(res, 404, { error: "model_empty", model: modelName });
          }
          // eslint-disable-next-line no-console
          console.error(`[models] manifest ${modelName} failed: ${e && e.message ? e.message : e}`);
          return sendJson(res, 502, {
            error: "model_manifest_failed",
            message: e && e.message ? String(e.message) : String(e),
          });
        }
      }

      const modelObjectMatch = pathname.match(
        /^\/api\/v1\/agents\/([^/]+)\/installator\/models\/([^/]+)\/objects\/([^/]+)$/,
      );
      if (method === "GET" && modelObjectMatch) {
        const agentIdPath = decodeURIComponent(modelObjectMatch[1]);
        const modelName = decodeURIComponent(modelObjectMatch[2]);
        const fileName = decodeURIComponent(modelObjectMatch[3]);
        const token = getBearerToken(req);
        const tokenCheck = store.validateControlToken(token, agentIdPath);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        if (!modelsStore.enabled) {
          return sendJson(res, 503, { error: "models_not_configured" });
        }
        if (!isSafeModelName(modelName)) {
          return sendJson(res, 400, { error: "invalid_model" });
        }
        if (!isSafeInstallatorObjectBasename(fileName)) {
          return sendJson(res, 400, { error: "invalid_object" });
        }
        try {
          const obj = await modelsStore.openModelObject(modelName, fileName);
          // eslint-disable-next-line no-console
          console.log(
            `[models] object ${modelName}/${fileName} agent=${agentIdPath} bytes=${obj.contentLength || "?"} src=${modelsStore.s3Uri()}`,
          );
          return pipeS3BodyToResponse(res, obj);
        } catch (e) {
          if (e && (e.code === "object_not_found" || e.message === "object_not_found")) {
            return sendJson(res, 404, { error: "object_not_found", model: modelName, file: fileName });
          }
          // eslint-disable-next-line no-console
          console.error(`[models] object ${modelName}/${fileName} failed: ${e && e.message ? e.message : e}`);
          return sendJson(res, 502, {
            error: "model_object_failed",
            message: e && e.message ? String(e.message) : String(e),
          });
        }
      }

      const logUploadMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/logs\/upload$/);
      if (method === "POST" && logUploadMatch) {
        const agentIdPath = decodeURIComponent(logUploadMatch[1]);
        const token = getBearerToken(req);
        const tokenCheck = store.validateControlToken(token, agentIdPath);
        if (!tokenCheck.ok) return sendJson(res, 401, { error: "unauthorized" });
        if (!logsS3Client || !logsBucket) return sendJson(res, 503, { error: "logs_s3_not_configured" });
        if (logUploadInflight >= logUploadMaxInflight) {
          store.recordServerLogUploadEvent({
            agent_id: agentIdPath,
            level: "warn",
            outcome: "rejected_busy",
            message: "max inflight log uploads reached",
            inflight: logUploadInflight,
            max_inflight: logUploadMaxInflight,
          });
          return sendJson(res, 429, { error: "log_upload_busy", inflight: logUploadInflight, max_inflight: logUploadMaxInflight });
        }

        logUploadInflight += 1;
        try {
          const q = url.searchParams;
          const agentId = String(q.get("agent_id") || "").trim();
          const serviceType = String(q.get("service_type") || "").trim();
          const instanceKey = String(q.get("instance_key") || "").trim();
          const fileRelRaw = String(q.get("file_rel") || q.get("file_basename") || "").trim();
          const fileRel = sanitizeRelPath(fileRelRaw);
          const sourcePath = String(q.get("source_path") || "").slice(0, 1024);
          const contentType = String(req.headers["content-type"] || "application/octet-stream");
          const originalSize = Number(q.get("original_size") || 0);
          const uploadTruncated = String(q.get("upload_truncated") || "").toLowerCase() === "true";
          if (!agentId || agentId !== agentIdPath) return sendJson(res, 400, { error: "invalid_agent_id" });
          if (!serviceType || !instanceKey || !fileRelRaw) {
            return sendJson(res, 400, { error: "invalid_request" });
          }

          const body = await readRequestBuffer(req, logUploadMaxPayloadBytes);
          const key = buildLogObjectKey({
            prefix: logsPrefix,
            agentId,
            serviceType,
            instanceKey,
            fileRelPath: fileRel,
            fileBasename: fileRel,
          });
          try {
            await logsS3Client.send(
              new PutObjectCommand({
                Bucket: logsBucket,
                Key: key,
                Body: body,
                ContentType: contentType,
                Metadata: {
                  "agent-id": agentId,
                  "service-type": serviceType,
                  "source-path": sourcePath,
                  "original-size": String(originalSize),
                  "upload-truncated": uploadTruncated ? "true" : "false",
                  "uploaded-at": new Date().toISOString(),
                  "ingest-via": "control-plane-api",
                },
              }),
            );
          } catch (e) {
            const msg = e && e.message ? e.message : String(e);
            // eslint-disable-next-line no-console
            console.error(
              `[logs/upload] put failed agent=${agentId} service=${serviceType} file=${fileRel} bytes=${body.length} key=${key}: ${msg}`,
            );
            store.recordServerLogUploadEvent({
              agent_id: agentId,
              service_type: serviceType,
              file: fileRel,
              key,
              bytes: body.length,
              level: "error",
              outcome: "s3_put_failed",
              message: msg,
            });
            return sendJson(res, 500, {
              error: "s3_put_failed",
              message: msg,
              key,
              bucket: logsBucket,
            });
          }
          store.recordServerLogUploadEvent({
            agent_id: agentId,
            service_type: serviceType,
            file: fileRel,
            key,
            bytes: body.length,
            level: "info",
            outcome: "uploaded",
            message: "uploaded",
          });
          const response = {
            ok: true,
            key,
            bucket: logsBucket,
            uploaded_bytes: body.length,
          };
          if (tokenCheck.expires_at) {
            const expMs = Date.parse(tokenCheck.expires_at);
            const rotateBeforeMs = controlTokenRotateBeforeSeconds * 1000;
            if (!Number.isNaN(expMs) && expMs - Date.now() <= rotateBeforeMs) {
              const rotated = store.issueControlToken(agentIdPath);
              response.control_token = rotated.control_token;
              response.control_token_expires_at = rotated.control_token_expires_at;
            }
          }
          return sendJson(res, 200, response);
        } finally {
          logUploadInflight = Math.max(0, logUploadInflight - 1);
        }
      }

      const hostUploadEventsMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/log-upload-events$/);
      if (method === "GET" && hostUploadEventsMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const agentId = decodeURIComponent(hostUploadEventsMatch[1]);
        const limit = Number(url.searchParams.get("limit") || 200);
        return sendJson(res, 200, {
          agent_id: agentId,
          events: store.getAgentLogUploadEvents(agentId, limit),
          server_time: new Date().toISOString(),
        });
      }

      if (method === "GET" && pathname === "/api/v1/log-upload-events") {
        if (!(await authorizeUiRequest(req, res))) return;
        const limit = Number(url.searchParams.get("limit") || 300);
        const agentId = url.searchParams.get("agent_id") || "";
        return sendJson(res, 200, {
          agent_id: agentId || null,
          events: store.getServerLogUploadEvents(limit, agentId),
          server_time: new Date().toISOString(),
        });
      }

      if (method === "GET" && pathname === "/api/v1/log-text") {
        if (!(await authorizeUiRequest(req, res))) return;
        const type = String(url.searchParams.get("type") || "file_upload");
        const agentId = String(url.searchParams.get("agent_id") || "");
        const mode = String(url.searchParams.get("mode") || "tail");
        const lines = Number(url.searchParams.get("lines") || 200);
        const text = store.getTextLogView(type, agentId, mode, lines);
        if ((url.searchParams.get("format") || "json").toLowerCase() === "text") {
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          return res.end(String(text || ""));
        }
        return sendJson(res, 200, {
          type,
          agent_id: agentId || null,
          mode,
          lines,
          content: String(text || ""),
          server_time: new Date().toISOString(),
        });
      }

      /**
       * Memory/footprint probe. Answers the question pm2's RSS column cannot: how much of the
       * process is JS heap vs everything else, and which store collection is responsible.
       * A large `rss` next to a small `heapUsed` points at buffers/allocator retention rather than
       * at retained objects.
       */
      if (method === "GET" && pathname === "/api/v1/debug/memory") {
        if (!debugRoutesEnabled) return sendJson(res, 404, { error: "debug_routes_disabled" });
        const token = getBearerToken(req);
        if (!token || token !== debugToken) return sendJson(res, 401, { error: "unauthorized" });
        const mem = process.memoryUsage();
        return sendJson(res, 200, {
          memory_bytes: {
            rss: mem.rss,
            heap_total: mem.heapTotal,
            heap_used: mem.heapUsed,
            external: mem.external,
            array_buffers: mem.arrayBuffers,
          },
          store: store.describeFootprint(),
          uptime_seconds: Math.round(process.uptime()),
          server_time: new Date().toISOString(),
        });
      }

      if (method === "GET" && pathname === "/api/v1/debug/hosts") {
        if (!debugRoutesEnabled) return sendJson(res, 404, { error: "debug_routes_disabled" });
        const token = getBearerToken(req);
        if (!token || token !== debugToken) return sendJson(res, 401, { error: "unauthorized" });
        return sendJson(res, 200, { hosts: store.getHostsView(), server_time: new Date().toISOString() });
      }

      if (method === "GET" && pathname === "/api/v1/hosts/summary") {
        if (!(await authorizeUiRequest(req, res))) return;
        return sendJson(res, 200, { hosts: store.getHostsSummary(), server_time: new Date().toISOString() });
      }

      if (method === "GET" && pathname === "/api/v1/hosts") {
        if (!(await authorizeUiRequest(req, res))) return;
        return sendJson(res, 200, { hosts: store.getPortalHostsList(), server_time: new Date().toISOString() });
      }

      if (method === "GET" && pathname === "/api/v1/sleep-board") {
        if (!(await authorizeUiRequest(req, res))) return;
        return sendJson(res, 200, { ...store.sleepBoard(), server_time: new Date().toISOString() });
      }

      if (pathname === "/api/v1/sleep-schedules" && (method === "GET" || method === "POST")) {
        if (!(await authorizeUiRequest(req, res))) return;
        if (method === "GET") {
          return sendJson(res, 200, { schedules: store.listSleepSchedules(), server_time: new Date().toISOString() });
        }
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        return sendJson(res, 201, store.createSleepSchedule(payload));
      }

      {
        const scheduleAgents = pathname.match(/^\/api\/v1\/sleep-schedules\/([^/]+)\/agents$/);
        if (scheduleAgents && method === "POST") {
          if (!(await authorizeUiRequest(req, res))) return;
          const raw = await readRequestBody(req);
          const payload = raw ? JSON.parse(raw) : {};
          return sendJson(res, 200, store.setSleepScheduleAgents(decodeURIComponent(scheduleAgents[1]), payload));
        }
        const scheduleDelete = pathname.match(/^\/api\/v1\/sleep-schedules\/([^/]+)\/delete$/);
        if (scheduleDelete && method === "POST") {
          if (!(await authorizeUiRequest(req, res))) return;
          return sendJson(res, 200, store.deleteSleepSchedule(decodeURIComponent(scheduleDelete[1])));
        }
        const scheduleOne = pathname.match(/^\/api\/v1\/sleep-schedules\/([^/]+)$/);
        if (scheduleOne && method === "POST") {
          if (!(await authorizeUiRequest(req, res))) return;
          const raw = await readRequestBody(req);
          const payload = raw ? JSON.parse(raw) : {};
          return sendJson(res, 200, store.updateSleepSchedule(decodeURIComponent(scheduleOne[1]), payload));
        }
      }

      if (method === "POST" && pathname === "/api/v1/sleep-now") {
        if (!(await authorizeUiRequest(req, res))) return;
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        return sendJson(res, 201, store.createSleepNow(payload));
      }

      if (method === "POST" && pathname === "/api/v1/sleep-wake") {
        if (!(await authorizeUiRequest(req, res))) return;
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        return sendJson(res, 200, store.wakeAgents(payload && payload.agent_ids));
      }

      if (pathname === "/api/v1/sleep-windows" && (method === "GET" || method === "POST")) {
        if (!(await authorizeUiRequest(req, res))) return;
        if (method === "GET") {
          return sendJson(res, 200, { windows: store.listSleepWindows(), server_time: new Date().toISOString() });
        }
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        return sendJson(res, 201, store.createSleepWindows(payload));
      }

      if (method === "POST" && pathname === "/api/v1/sleep-windows/wake") {
        if (!(await authorizeUiRequest(req, res))) return;
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        return sendJson(res, 200, store.wakeSleepWindows(payload));
      }

      if (method === "POST" && pathname === "/api/v1/sleep-windows/extend") {
        if (!(await authorizeUiRequest(req, res))) return;
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        return sendJson(res, 200, store.extendSleepWindows(payload));
      }

      if (method === "GET" && pathname === "/api/v1/hosts/lookup") {
        if (!(await authorizeUiRequest(req, res))) return;
        const result = hostLookup.lookupHosts(
          store.agents.values(),
          {
            hostname: url.searchParams.get("hostname"),
            ec2_instance_id: url.searchParams.get("ec2_instance_id"),
            mac: url.searchParams.get("mac"),
            ip: url.searchParams.get("ip"),
            host_type: url.searchParams.get("host_type"),
          },
          { deadTimeoutMs: store.deadTimeoutMs },
        );
        if (!result.ok) return sendJson(res, 400, { error: result.error });
        return sendJson(res, 200, { matches: result.matches, server_time: new Date().toISOString() });
      }

      if (method === "GET" && pathname === "/api/v1/alerts") {
        if (!(await authorizeUiRequest(req, res))) return;
        const q = url.searchParams;
        const alerts = store.getPortalAlerts({
          kind: q.get("kind") || undefined,
          environment: q.get("environment") || undefined,
          product: q.get("product") || undefined,
          agent_id: q.get("agent_id") || q.get("host") || undefined,
          since: q.get("since") || undefined,
        });
        return sendJson(res, 200, {
          alerts,
          thresholds: {
            cpu_percent: store.metricCpuThreshold,
            memory_percent: store.metricMemThreshold,
          },
          server_time: new Date().toISOString(),
        });
      }

      const portalHostMatch = pathname.match(/^\/api\/v1\/hosts\/([^/]+)$/);
      if (method === "GET" && portalHostMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const agentId = decodeURIComponent(portalHostMatch[1]);
        const host = store.getPortalHostDetail(agentId);
        if (!host) return sendJson(res, 404, { error: "unknown_agent", agent_id: agentId });
        return sendJson(res, 200, { host, server_time: new Date().toISOString() });
      }

      const portalHostServicesMatch = pathname.match(/^\/api\/v1\/hosts\/([^/]+)\/services$/);
      if (method === "GET" && portalHostServicesMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const agentId = decodeURIComponent(portalHostServicesMatch[1]);
        const services = store.getPortalHostServices(agentId);
        if (services == null) return sendJson(res, 404, { error: "unknown_agent", agent_id: agentId });
        return sendJson(res, 200, { agent_id: agentId, services, server_time: new Date().toISOString() });
      }

      if (method === "GET" && pathname === "/api/v1/ui/views") {
        if (!(await authorizeUiRequest(req, res))) return;
        const pageType = String(url.searchParams.get("type") || "hosts");
        const views = store.listUiViews(req.portalUserId, pageType);
        return sendJson(res, 200, { views, server_time: new Date().toISOString() });
      }

      const uiViewMatch = pathname.match(/^\/api\/v1\/ui\/views\/([^/]+)$/);
      if (uiViewMatch) {
        const viewId = decodeURIComponent(uiViewMatch[1]);
        if (method === "GET") {
          if (!(await authorizeUiRequest(req, res))) return;
          const pageType = String(url.searchParams.get("type") || "");
          const view = store.getUiView(viewId, req.portalUserId, pageType);
          if (!view) return sendJson(res, 404, { error: "unknown_view", id: viewId });
          return sendJson(res, 200, { view, server_time: new Date().toISOString() });
        }
        if (method === "PUT") {
          if (!(await authorizeUiRequest(req, res))) return;
          const raw = await readRequestBody(req);
          const payload = raw ? JSON.parse(raw) : {};
          try {
            const view = store.updateUiView(viewId, req.portalUserId, payload);
            return sendJson(res, 200, { view, server_time: new Date().toISOString() });
          } catch (e) {
            const msg = e && e.message ? e.message : String(e);
            if (msg === "view_read_only") return sendJson(res, 403, { error: msg });
            if (msg === "unknown_view") return sendJson(res, 404, { error: msg });
            throw e;
          }
        }
        if (method === "DELETE") {
          if (!(await authorizeUiRequest(req, res))) return;
          const pageType = String(url.searchParams.get("type") || "");
          try {
            const result = store.deleteUiView(viewId, req.portalUserId, pageType);
            return sendJson(res, 200, { ...result, server_time: new Date().toISOString() });
          } catch (e) {
            const msg = e && e.message ? e.message : String(e);
            if (msg === "view_read_only") return sendJson(res, 403, { error: msg });
            if (msg === "unknown_view") return sendJson(res, 404, { error: msg });
            throw e;
          }
        }
      }

      if (method === "POST" && pathname === "/api/v1/ui/views") {
        if (!(await authorizeUiRequest(req, res))) return;
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        try {
          const view = store.createUiView(req.portalUserId, payload);
          return sendJson(res, 201, { view, server_time: new Date().toISOString() });
        } catch (e) {
          const msg = e && e.message ? e.message : String(e);
          if (msg === "view_id_conflict") return sendJson(res, 409, { error: msg });
          if (msg === "view_title_required" || msg === "view_columns_required") return sendJson(res, 400, { error: msg });
          throw e;
        }
      }

      if (method === "GET" && pathname === "/api/v1/portal/products") {
        if (!(await authorizeUiRequest(req, res))) return;
        const productsPath = path.resolve(__dirname, "..", "portal", "products.json");
        if (!fs.existsSync(productsPath)) {
          return sendJson(res, 200, { products: [], server_time: new Date().toISOString() });
        }
        const products = JSON.parse(fs.readFileSync(productsPath, "utf8"));
        return sendJson(res, 200, { ...products, server_time: new Date().toISOString() });
      }

      const tagSetMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/tags$/);
      if (method === "PUT" && tagSetMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const result = store.setAgentTags(tagSetMatch[1], payload.tags || {});
        return sendJson(res, 200, result);
      }

      if (method === "GET" && pathname === "/api/v1/tags/hosts") {
        if (!(await authorizeUiRequest(req, res))) return;
        return sendJson(res, 200, { hosts: store.getHostsSummary(), server_time: new Date().toISOString() });
      }
      if (method === "GET" && pathname === "/api/v1/services/list") {
        if (!(await authorizeUiRequest(req, res))) return;
        return sendJson(res, 200, { services: store.getServicesList(), server_time: new Date().toISOString() });
      }
      if (method === "GET" && pathname === "/api/v1/environments/list") {
        if (!(await authorizeUiRequest(req, res))) return;
        return sendJson(res, 200, { services: store.getEnvironmentServicesList(), server_time: new Date().toISOString() });
      }

      const serviceTagSetMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/services\/tags$/);
      if (method === "PUT" && serviceTagSetMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const result = store.setServiceTags(
          serviceTagSetMatch[1],
          payload.service_type,
          payload.instance_key,
          payload.tags || {},
        );
        return sendJson(res, 200, result);
      }

      const serviceMetaSetMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/services\/metadata$/);
      if (method === "PUT" && serviceMetaSetMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const result = store.setServiceMetadata(
          serviceMetaSetMatch[1],
          payload.service_type,
          payload.instance_key,
          {
            group: payload.group || {},
            links: Array.isArray(payload.links) ? payload.links : [],
          },
        );
        return sendJson(res, 200, result);
      }

      const serviceConfigSetMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/services\/config$/);
      if (method === "POST" && serviceConfigSetMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const agentId = serviceConfigSetMatch[1];
        const serviceType = String(payload.service_type || "").trim();
        const instanceKey = String(payload.instance_key || "").trim();
        if (!serviceType || !instanceKey) {
          return sendJson(res, 400, { error: "service_type_and_instance_key_required" });
        }
        try {
          const result = store.createServiceConfigUpdateJob({
            type: "service_config_update",
            targets: { agent_ids: [agentId] },
            scope: { service_type: serviceType, instance_key: instanceKey },
            config: {
              environment: payload.environment,
              product: payload.product,
              client: payload.client,
              log_targets: payload.log_targets,
              links: payload.links,
            },
            updated_by: req.portalUserId || "portal",
          });
          return sendJson(res, 200, result);
        } catch (e) {
          const msg = e && e.message ? e.message : String(e);
          if (msg === "unknown_service_instance") return sendJson(res, 404, { error: "unknown_service_instance" });
          if (msg === "service_config_update_single_agent_required") {
            return sendJson(res, 400, { error: "service_config_update_single_agent_required" });
          }
          throw e;
        }
      }

      const serviceDeleteMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/services$/);
      if (method === "DELETE" && serviceDeleteMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const serviceType = url.searchParams.get("service_type") || "";
        const instanceKey = url.searchParams.get("instance_key") || "";
        if (!serviceType || !instanceKey) return sendJson(res, 400, { error: "service_type_and_instance_key_required" });
        const result = store.deleteServiceInstance(serviceDeleteMatch[1], serviceType, instanceKey);
        return sendJson(res, 200, result);
      }

      const agentDeleteMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)$/);
      if (method === "DELETE" && agentDeleteMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        const result = store.deleteAgent(agentDeleteMatch[1]);
        return sendJson(res, 200, result);
      }

      const logFilesMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/services\/log-files$/);
      if (method === "GET" && logFilesMatch) {
        if (!(await authorizeUiRequest(req, res))) return;
        if (!logsS3Client || !logsBucket) return sendJson(res, 503, { error: "logs_s3_not_configured" });

        const agentId = decodeURIComponent(logFilesMatch[1]);
        const q = url.searchParams;
        const serviceType = q.get("service_type") || "";
        const instanceKey = q.get("instance_key") || "";
        if (!serviceType || !instanceKey) return sendJson(res, 400, { error: "service_type_and_instance_key_required" });

        const identity = resolveLogViewIdentity(store, agentId, serviceType, instanceKey);
        if (!identity) return sendJson(res, 404, { error: "unknown_service_instance" });

        const canonType = identity.canonType;
        const canonKey = identity.canonKey;
        const instanceKeySlashNorm = String(canonKey).replace(/\\/g, "/");
        const instanceKeyCandidates = [String(canonKey)];
        if (instanceKeySlashNorm !== String(canonKey)) instanceKeyCandidates.push(instanceKeySlashNorm);

        async function listObjectsUnderPrefix(s3Prefix) {
          const out = [];
          let continuationToken = undefined;
          for (let page = 0; page < 25; page += 1) {
            const listReq = {
              Bucket: logsBucket,
              Prefix: s3Prefix,
              MaxKeys: 200,
            };
            if (continuationToken) listReq.ContinuationToken = continuationToken;
            const listOut = await logsS3Client.send(new ListObjectsV2Command(listReq));
            for (const o of listOut.Contents || []) {
              if (!o.Key) continue;
              const keyPosix = o.Key.replace(/\\/g, "/");
              const basename = path.posix.basename(keyPosix);
              if (!basename) continue;
              const relPath = s3Prefix && keyPosix.startsWith(s3Prefix) ? keyPosix.slice(s3Prefix.length) : basename;
              out.push({
                basename,
                rel_path: relPath || basename,
                key: o.Key,
                size: o.Size != null ? Number(o.Size) : 0,
                last_modified: o.LastModified ? o.LastModified.toISOString() : null,
              });
            }
            if (!listOut.IsTruncated) break;
            continuationToken = listOut.NextContinuationToken;
            if (!continuationToken) break;
          }
          return out;
        }

        try {
          let files = [];
          let s3Prefix = "";
          let resolvedInstanceKey = String(canonKey);
          let resolvedVia = "primary";
          for (let i = 0; i < instanceKeyCandidates.length; i += 1) {
            const ik = instanceKeyCandidates[i];
            const p = buildServiceLogsPrefix({
              prefix: logsPrefix,
              agentId,
              serviceType: canonType,
              instanceKey: ik,
            });
            const batch = await listObjectsUnderPrefix(p);
            if (batch.length) {
              files = batch;
              s3Prefix = p;
              resolvedInstanceKey = ik;
              resolvedVia = i === 0 ? "primary" : "slash_normalized_instance_key";
              break;
            }
            if (i === 0) s3Prefix = p;
          }
          files.sort((a, b) => String(a.rel_path || a.basename).localeCompare(String(b.rel_path || b.basename)));
          const hintEmpty =
            "This control-plane lists bucket " +
            logsBucket +
            " under logs prefix \"" +
            logsPrefix +
            "\". The uploader must use the same bucket and prefix (LOG_UPLOAD_S3_* on agent-service). Compare the full \"Listed prefix\" line to the key path in the S3 console: the first segment after the bucket name must match exactly (do not set CONTROL_PLANE_LOGS_S3_PREFIX from the bucket name unless it is really the same string). If agent_id, service_type, and instance_key_hash already match S3 but no objects appear, the logs prefix is wrong. The folder after the service name is a hash of instance_key (backslash vs slash paths hash differently).";
          return sendJson(res, 200, {
            files,
            prefix: s3Prefix,
            bucket: logsBucket,
            logs_prefix: logsPrefix,
            agent_id: agentId,
            instance_key_hash: instanceKeyHash(resolvedInstanceKey),
            resolved_instance_key: resolvedInstanceKey,
            resolved_via: resolvedVia,
            empty_hint: files.length ? null : hintEmpty,
            server_time: new Date().toISOString(),
          });
        } catch (e) {
          const msg = e && e.message ? e.message : String(e);
          return sendJson(res, 500, { error: "s3_list_failed", message: msg });
        }
      }

      const logsMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/services\/logs$/);
      if (method === "GET" && logsMatch) {
        setNoStoreHeaders(res);
        if (!(await authorizeUiRequest(req, res))) return;
        if (!logsS3Client || !logsBucket) return sendJson(res, 503, { error: "logs_s3_not_configured" });

        const agentId = decodeURIComponent(logsMatch[1]);
        const q = url.searchParams;
        const serviceType = q.get("service_type") || "";
        const instanceKey = q.get("instance_key") || "";
        let file = q.get("file") || "";
        const mode = (q.get("mode") || "tail").toLowerCase();
        const lines = Math.min(5000, Math.max(1, Number(q.get("lines") || 200)));
        const maxBytes = Math.min(50 * 1024 * 1024, Math.max(4096, Number(q.get("max_bytes") || 1048576)));
        const fmt = (q.get("format") || "text").toLowerCase();

        if (!serviceType || !instanceKey) return sendJson(res, 400, { error: "service_type_and_instance_key_required" });
        const fileRaw = String(file || "").trim();
        file = sanitizeRelPath(fileRaw);
        if (!fileRaw || file === "." || !file) return sendJson(res, 400, { error: "file_required" });

        const identity = resolveLogViewIdentity(store, agentId, serviceType, instanceKey);
        if (!identity) return sendJson(res, 404, { error: "unknown_service_instance" });

        const canonType = identity.canonType;
        const canonKey = identity.canonKey;
        const instanceKeySlashNorm = String(canonKey).replace(/\\/g, "/");
        const instanceKeyForKey = [String(canonKey)];
        if (instanceKeySlashNorm !== String(canonKey)) instanceKeyForKey.push(instanceKeySlashNorm);

        function buildKeyForInstanceKey(ik, fileRel) {
          return buildLogObjectKey({
            prefix: logsPrefix,
            agentId,
            serviceType: canonType,
            instanceKey: ik,
            fileRelPath: fileRel,
            fileBasename: fileRel,
          });
        }

        try {
          let key = buildKeyForInstanceKey(instanceKeyForKey[0], file);
          let head = null;
          let altKey = null;
          let altHead = null;

          async function tryHead(s3Key) {
            try {
              const h = await logsS3Client.send(new HeadObjectCommand({ Bucket: logsBucket, Key: s3Key }));
              return { ok: true, head: h };
            } catch (e) {
              const sc = e && e.$metadata && e.$metadata.httpStatusCode;
              if (sc === 404) return { ok: false, notFound: true };
              throw e;
            }
          }

          const primary = await tryHead(key);
          if (primary.ok) {
            head = primary.head;
          }

          if (!head && file.includes("/")) {
            const flat = path.posix.basename(file);
            const flatKey = buildKeyForInstanceKey(instanceKeyForKey[0], flat);
            const flatHead = await tryHead(flatKey);
            if (flatHead.ok) {
              key = flatKey;
              head = flatHead.head;
            }
          }

          if (instanceKeyForKey.length > 1) {
            altKey = buildKeyForInstanceKey(instanceKeyForKey[1], file);
            const alt = await tryHead(altKey);
            if (alt.ok) {
              altHead = alt.head;
            }
          }

          if (!head && !altHead) {
            if (altKey) {
              return sendJson(res, 404, {
                error: "log_not_in_s3",
                key,
                alt_key: altKey,
                hint: "Ensure agent-service LOG_UPLOAD_S3_* matches control-plane CONTROL_PLANE_LOGS_S3_* and the log file basename is correct",
              });
            }
            return sendJson(res, 404, {
              error: "log_not_in_s3",
              key,
              hint: "Ensure agent-service LOG_UPLOAD_S3_* matches control-plane CONTROL_PLANE_LOGS_S3_* and the log file basename is correct",
            });
          }

          // If both keys exist (slash/backslash variants), always serve the freshest object.
          if (head && altHead) {
            const primaryTs = Date.parse(String(head.LastModified || ""));
            const altTs = Date.parse(String(altHead.LastModified || ""));
            if (!Number.isNaN(altTs) && (Number.isNaN(primaryTs) || altTs > primaryTs)) {
              key = altKey;
              head = altHead;
            }
          } else if (!head && altHead) {
            key = altKey;
            head = altHead;
          }
          const totalSize = Number(head.ContentLength || 0);

          if (mode === "full") {
            if (totalSize <= maxBytes) {
              const obj = await logsS3Client.send(new GetObjectCommand({ Bucket: logsBucket, Key: key }));
              const buf = await streamToBuffer(obj.Body);
              const text = buf.toString("utf8");
              respondLogPayload(
                res,
                fmt,
                {
                  agent_id: agentId,
                  service_type: serviceType,
                  instance_key: instanceKey,
                  file,
                  mode: "full",
                  s3_key: key,
                  truncated_bytes: false,
                  content_length: totalSize,
                  returned_bytes: buf.length,
                  content: text,
                },
                text,
              );
              return;
            }
            const start = totalSize - maxBytes;
            const rng = await logsS3Client.send(
              new GetObjectCommand({
                Bucket: logsBucket,
                Key: key,
                Range: `bytes=${start}-${totalSize - 1}`,
              }),
            );
            const buf = await streamToBuffer(rng.Body);
            const text = buf.toString("utf8");
            respondLogPayload(
              res,
              fmt,
              {
                agent_id: agentId,
                service_type: serviceType,
                instance_key: instanceKey,
                file,
                mode: "full",
                s3_key: key,
                truncated_bytes: true,
                content_length: totalSize,
                returned_bytes: buf.length,
                content: text,
              },
              text,
            );
            return;
          }

          if (mode === "tail") {
            if (totalSize === 0) {
              respondLogPayload(
                res,
                fmt,
                {
                  agent_id: agentId,
                  service_type: serviceType,
                  instance_key: instanceKey,
                  file,
                  mode: "tail",
                  s3_key: key,
                  lines,
                  content_length: 0,
                  content: "",
                },
                "",
              );
              return;
            }
            const win = Math.min(totalSize, maxBytes);
            const start = totalSize - win;
            const rng = await logsS3Client.send(
              new GetObjectCommand({
                Bucket: logsBucket,
                Key: key,
                Range: `bytes=${start}-${totalSize - 1}`,
              }),
            );
            const buf = await streamToBuffer(rng.Body);
            const text = tailLinesFromBuffer(buf, lines);
            respondLogPayload(
              res,
              fmt,
              {
                agent_id: agentId,
                service_type: serviceType,
                instance_key: instanceKey,
                file,
                mode: "tail",
                s3_key: key,
                lines,
                window_bytes: win,
                content_length: totalSize,
                content: text,
              },
              text,
            );
            return;
          }

          return sendJson(res, 400, { error: "invalid_mode", allowed: ["full", "tail"] });
        } catch (e) {
          const msg = e && e.message ? e.message : String(e);
          return sendJson(res, 500, { error: "s3_read_failed", message: msg, key });
        }
      }

      if (method === "GET" && pathname.startsWith("/products/")) {
        if (pathname === "/products/s3-files/index.js" || pathname === "/products/s3-files/index.js/") {
          const built = path.join(publicDir, "products", "s3-files", "index.js");
          const src = path.resolve(__dirname, "..", "..", "s3-files", "public", "js", "s3-files-page.js");
          const filePath = fs.existsSync(built) ? built : src;
          if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
            const data = fs.readFileSync(filePath);
            return sendBytes(res, 200, getContentType(filePath), data);
          }
        }
        return servePublicFile(res, pathname.slice(1));
      }

      if (method === "GET" && (pathname === "/index.html" || pathname === "/public/index.html")) {
        res.statusCode = 302;
        res.setHeader("Location", "/portal/");
        return res.end();
      }

      if (method === "GET" && pathname === "/log-viewer") {
        return servePublicFile(res, "log-viewer.html");
      }
      if (method === "GET" && pathname === "/log-upload-viewer") {
        return servePublicFile(res, "log-upload-viewer.html");
      }
      if (
        method === "GET" &&
        (pathname === "/samples/stat-integration-sample" ||
          pathname === "/samples/stat-integration-sample.html" ||
          pathname === "/samples/injecto-package-install" ||
          pathname === "/samples/injecto-package-install.html")
      ) {
        const samplePath = path.resolve(__dirname, "..", "docs", "samples", "stat-integration-sample.html");
        if (!fs.existsSync(samplePath) || !fs.statSync(samplePath).isFile()) {
          return sendJson(res, 404, { error: "not_found" });
        }
        const data = fs.readFileSync(samplePath);
        return sendBytes(res, 200, "text/html; charset=utf-8", data);
      }

      if (method === "GET" && pathname === "/login") {
        return servePublicFile(res, "login.html");
      }

      if (method === "GET" && (pathname === "/portal" || pathname === "/portal/")) {
        return servePortalSpa(res, "");
      }
      if (method === "GET" && pathname.startsWith("/portal/")) {
        return servePortalSpa(res, pathname.slice("/portal/".length));
      }

      if (method === "GET" && pathname.startsWith("/public/")) {
        return servePublicFile(res, pathname.slice("/public/".length));
      }

      if (method === "GET" && pathname === "/") {
        res.statusCode = 302;
        res.setHeader("Location", "/portal/");
        return res.end();
      }

      return sendJson(res, 404, { error: "not_found" });
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      if (msg === "payload_too_large") return sendJson(res, 413, { error: "payload_too_large" });
      if (msg === "invalid_request") return sendJson(res, 400, { error: "invalid_request" });
      if (msg === "unauthorized") return sendJson(res, 401, { error: "unauthorized" });
      if (msg === "unknown_agent") return sendJson(res, 404, { error: "unknown_agent" });
      if (msg === "agent_ids_required") return sendJson(res, 400, { error: "agent_ids_required" });
      if (msg === "invalid_window") return sendJson(res, 400, { error: "invalid_window" });
      if (msg === "sleep_overlap") return sendJson(res, 409, { error: "sleep_overlap" });
      if (msg === "unknown_window") return sendJson(res, 404, { error: "unknown_window" });
      if (msg === "unknown_schedule") return sendJson(res, 404, { error: "unknown_schedule" });
      if (msg === "invalid_schedule") return sendJson(res, 400, { error: "invalid_schedule" });
      if (msg === "platform_not_windows") return sendJson(res, 400, { error: "platform_not_windows" });
      if (msg === "agent_has_schedule") return sendJson(res, 409, { error: "agent_has_schedule" });
      if (msg === "unknown_service_instance") return sendJson(res, 404, { error: "unknown_service_instance" });
      if (msg === "service_not_dead") return sendJson(res, 409, { error: "service_not_dead" });
      if (msg === "service_not_live") return sendJson(res, 409, { error: "service_not_live" });
      if (msg === "pm2_name_unresolved") return sendJson(res, 400, { error: "pm2_name_unresolved" });
      if (msg === "invalid_pm2_action") return sendJson(res, 400, { error: "invalid_pm2_action" });
      if (msg === "pm2_service_action_single_agent_required") return sendJson(res, 400, { error: "pm2_service_action_single_agent_required" });
      if (msg === "service_scope_required") return sendJson(res, 400, { error: "service_scope_required" });
      if (msg === "view_read_only") return sendJson(res, 403, { error: "view_read_only" });
      if (msg === "unknown_view") return sendJson(res, 404, { error: "unknown_view" });
      if (msg === "view_id_conflict") return sendJson(res, 409, { error: "view_id_conflict" });
      return sendJson(res, 500, { error: "internal_error", message: msg });
    }
  });

  server.listen(port, () => {
    console.log(`control-plane listening on http://${host}:${port}`);
    console.log(`control-plane state file: ${stateFile}`);
    console.log(
      debugRoutesEnabled
        ? "[debug] /api/v1/debug/* ENABLED (CONTROL_PLANE_DEBUG_TOKEN is set) — do not expose publicly"
        : "[debug] /api/v1/debug/* disabled (CONTROL_PLANE_DEBUG_TOKEN not set)",
    );
    console.log(`[commands] catalog mode=${packageCatalog.mode} root=${packageCatalog.describeRoot()}`);
    console.log(`[script-uploads] mode=${scriptUploads.mode} root=${scriptUploads.describeRoot()}`);
    if (apiLogEnabled) {
      console.log(
        `[api] request logging enabled (/api/*, /auth/*${apiLogHeartbeat ? ", heartbeats" : ""})`,
      );
    }
    console.table(config.trace());
  });

  const flushTimer = setInterval(() => {
    store.flushToDiskAsync().catch((e) => {
      // eslint-disable-next-line no-console
      console.error("control-plane flush failed:", e && e.message ? e.message : e);
    });
  }, stateFlushMs);

  // Separate, slower cadence than the flush: pruning walks and sorts every terminal job, which is
  // pointless work to repeat every few seconds.
  const pruneTimer = setInterval(() => {
    try {
      store.pruneJobs();
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("control-plane job prune failed:", e && e.message ? e.message : e);
    }
  }, Math.max(stateFlushMs, Number(config.CONTROL_PLANE_JOB_PRUNE_INTERVAL_MS || 60_000)));

  function shutdown() {
    clearInterval(flushTimer);
    clearInterval(pruneTimer);
    try { store.flushToDisk({ force: true }); } catch {}
    process.exit(0);
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e && e.message ? e.message : e);
  process.exit(1);
});

