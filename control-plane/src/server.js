const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { S3Client, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command } = require("@aws-sdk/client-s3");
const { buildLogObjectKey, buildServiceLogsPrefix, instanceKeyHash } = require(path.join(
  __dirname,
  "..",
  "..",
  "lib",
  "logs-s3.js",
));
const config = require("./config");

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 5 * 1024 * 1024) reject(new Error("payload_too_large"));
    });
    req.on("end", () => resolve(body));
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

function randomToken() {
  return crypto.randomBytes(24).toString("hex");
}

class Store {
  constructor(opts) {
    const o = opts || {};
    this.deadTimeoutMs = Number(o.deadTimeoutMs || 90 * 1000);
    this.cleanupTimeoutMs = Number(o.cleanupTimeoutMs || 10 * 60 * 1000);
    this.stateFile = o.stateFile || null;
    this.flushIntervalMs = Number(o.flushIntervalMs || 5000);
    this.agents = new Map(); // agent_id -> agent record
    this.tokens = new Map(); // token -> agent_id
    this.dirty = false;
  }

  _serviceKey(serviceType, instanceKey) {
    return `${String(serviceType || "").toLowerCase()}::${String(instanceKey || "").toLowerCase()}`;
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
      this.agents.set(rec.agent_id, rec);
      if (rec.control_token) this.tokens.set(rec.control_token, rec.agent_id);
    }
    this.dirty = false;
  }

  flushToDisk() {
    if (!this.stateFile || !this.dirty) return;
    const dir = path.dirname(this.stateFile);
    fs.mkdirSync(dir, { recursive: true });
    const state = {
      version: 1,
      saved_at: new Date().toISOString(),
      agents: Array.from(this.agents.values()),
    };
    const tmpPath = `${this.stateFile}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), "utf8");
    fs.renameSync(tmpPath, this.stateFile);
    this.dirty = false;
  }

  enroll(payload) {
    const agentId = payload && payload.agent_id;
    if (!agentId) throw new Error("invalid_request");

    let rec = this.agents.get(agentId);
    if (!rec) {
      const token = randomToken();
      rec = {
        agent_id: agentId,
        control_token: token,
        created_at: new Date().toISOString(),
        host_facts: payload.host_facts || {},
        tags: {},
        public_key_fingerprint: payload.public_key_fingerprint || null,
        last_seen_at: null,
        service_instances: [],
      };
      this.agents.set(agentId, rec);
      this.tokens.set(token, agentId);
      this.markDirty();
    } else {
      rec.host_facts = payload.host_facts || rec.host_facts;
      rec.public_key_fingerprint = payload.public_key_fingerprint || rec.public_key_fingerprint;
      this.markDirty();
    }

    return {
      agent_id: rec.agent_id,
      control_token: rec.control_token,
      lease_seconds: 300,
      server_time: new Date().toISOString(),
    };
  }

  getAgentIdByToken(token) {
    return this.tokens.get(token) || null;
  }

  heartbeat(agentIdPath, payload, tokenAgentId) {
    const agentId = payload && payload.agent_id;
    if (!agentIdPath || !agentId || agentId !== agentIdPath) throw new Error("invalid_request");
    if (!tokenAgentId || tokenAgentId !== agentIdPath) throw new Error("unauthorized");

    const rec = this.agents.get(agentIdPath);
    if (!rec) throw new Error("unknown_agent");

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    rec.last_seen_at = nowIso;
    rec.host_status = payload.host_status || {};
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
        tags: s.tags && typeof s.tags === "object" ? s.tags : (prev.tags || {}),
        group: s.group && typeof s.group === "object" ? s.group : (prev.group || {}),
        links: Array.isArray(s.links) ? s.links : (Array.isArray(prev.links) ? prev.links : []),
        install_root: s.install_root || null,
        config_roots: Array.isArray(s.config_roots) ? s.config_roots : [],
        config_files: Array.isArray(s.config_files) ? s.config_files : [],
        log_targets: Array.isArray(s.log_targets) ? s.log_targets : (Array.isArray(prev.log_targets) ? prev.log_targets : []),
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
    rec.updated_at = rec.last_seen_at;
    this.markDirty();

    return {
      lease_seconds: 300,
      next_heartbeat_in_seconds: 30,
    };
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
        tags: rec.tags || {},
        last_seen_at: rec.last_seen_at,
        services,
      });
    }
    return hosts;
  }

  getHostsSummary() {
    const hosts = [];
    for (const rec of this.agents.values()) {
      const services = (rec.service_instances || []).map((s) => ({
        service_type: s.service_type || "unknown",
        instance_key: s.instance_key || "?",
        version: s.version || null,
        pid: s.pid || null,
        tags: s.tags && typeof s.tags === "object" ? s.tags : {},
        group: s.group && typeof s.group === "object" ? s.group : {},
        links: Array.isArray(s.links) ? s.links : [],
        status: s.status || "unknown",
        last_seen_at: s.last_seen_at || null,
        missing_since_at: s.missing_since_at || null,
      }));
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
      hosts.push({
        agent_id: rec.agent_id,
        tags: rec.tags || {},
        service_count: services.length,
        services,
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
    for (const rec of this.agents.values()) {
      const hostTags = rec.tags || {};
      const services = Array.isArray(rec.service_instances) ? rec.service_instances : [];
      for (const s of services) {
        rows.push({
          host: rec.agent_id,
          host_tags: hostTags,
          service: s.service_type || "unknown",
          instance_key: s.instance_key || "?",
          pid: s.pid || null,
          tags: s.tags && typeof s.tags === "object" ? s.tags : {},
          group: s.group && typeof s.group === "object" ? s.group : {},
          links: Array.isArray(s.links) ? s.links : [],
          log_targets: Array.isArray(s.log_targets) ? s.log_targets : [],
          status: s.status || "unknown",
          heartbeat: s.last_seen_at || null,
        });
      }
    }
    return rows;
  }

  getEnvironmentServicesList() {
    const rows = this.getServicesList().map((r) => {
      const serviceEnv = r.tags && r.tags.environment ? r.tags.environment : null;
      const hostEnv = r.host_tags && r.host_tags.environment ? r.host_tags.environment : null;
      return {
        ...r,
        environment: serviceEnv || hostEnv || "unassigned",
      };
    });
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
}

async function main() {
  const host = config.CONTROL_PLANE_BIND;
  const port = config.CONTROL_PLANE_PORT;
  const debugToken = config.CONTROL_PLANE_DEBUG_TOKEN;
  const uiToken = config.CONTROL_PLANE_UI_TOKEN || debugToken;
  const deadTimeoutMs = config.CONTROL_PLANE_SERVICE_DEAD_TIMEOUT_MS;
  const cleanupTimeoutMs = config.CONTROL_PLANE_SERVICE_CLEANUP_TIMEOUT_MS;
  const stateFile = config.CONTROL_PLANE_STATE_FILE;
  const stateFlushMs = config.CONTROL_PLANE_STATE_FLUSH_MS;

  const store = new Store({ deadTimeoutMs, cleanupTimeoutMs, stateFile, flushIntervalMs: stateFlushMs });
  store.loadFromDisk();

  const logsBucket = String(config.CONTROL_PLANE_LOGS_S3_BUCKET || "").trim() || null;
  const logsRegion = (config.CONTROL_PLANE_LOGS_S3_REGION || config.AWS_REGION || "us-east-1").trim();
  const logsPrefix = config.CONTROL_PLANE_LOGS_S3_PREFIX.replace(/^\/+|\/+$/g, "");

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
    if (fmt === "json") return sendJson(res, 200, payload);
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    if (payload.s3_key) res.setHeader("X-Log-S3-Key", payload.s3_key);
    if (typeof payload.truncated_bytes === "boolean") res.setHeader("X-Log-Truncated", payload.truncated_bytes ? "true" : "false");
    if (payload.lines != null) res.setHeader("X-Log-Preview-Lines", String(payload.lines));
    res.end(textBody);
  }
  const publicDir = path.resolve(__dirname, "..", "public");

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

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method || "").toUpperCase();
      const url = new URL(req.url, `http://${host}:${port}`);
      const pathname = url.pathname;

      if (method === "GET" && pathname === "/health") {
        return sendJson(res, 200, {
          status: "ok",
          service: "control-plane",
          uptime: { seconds: process.uptime() },
          time: new Date().toISOString(),
          config: {
            safe: config.safe(),
            trace: config.trace(),
          },
        });
      }

      if (method === "POST" && pathname === "/api/v1/agents/enroll") {
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const result = store.enroll(payload);
        return sendJson(res, 200, result);
      }

      const hbMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/heartbeat$/);
      if (method === "POST" && hbMatch) {
        const token = getBearerToken(req);
        const tokenAgentId = store.getAgentIdByToken(token);
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const result = store.heartbeat(hbMatch[1], payload, tokenAgentId);
        return sendJson(res, 200, result);
      }

      if (method === "GET" && pathname === "/api/v1/debug/hosts") {
        const token = getBearerToken(req);
        if (token !== debugToken) return sendJson(res, 401, { error: "unauthorized" });
        return sendJson(res, 200, { hosts: store.getHostsView(), server_time: new Date().toISOString() });
      }

      if (method === "GET" && pathname === "/api/v1/hosts/summary") {
        const token = getBearerToken(req);
        if (token !== debugToken && token !== uiToken) return sendJson(res, 401, { error: "unauthorized" });
        return sendJson(res, 200, { hosts: store.getHostsSummary(), server_time: new Date().toISOString() });
      }

      const tagSetMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/tags$/);
      if (method === "PUT" && tagSetMatch) {
        const token = getBearerToken(req);
        if (token !== debugToken && token !== uiToken) return sendJson(res, 401, { error: "unauthorized" });
        const raw = await readRequestBody(req);
        const payload = raw ? JSON.parse(raw) : {};
        const result = store.setAgentTags(tagSetMatch[1], payload.tags || {});
        return sendJson(res, 200, result);
      }

      if (method === "GET" && pathname === "/api/v1/tags/hosts") {
        const token = getBearerToken(req);
        if (token !== debugToken && token !== uiToken) return sendJson(res, 401, { error: "unauthorized" });
        return sendJson(res, 200, { hosts: store.getHostsSummary(), server_time: new Date().toISOString() });
      }
      if (method === "GET" && pathname === "/api/v1/services/list") {
        const token = getBearerToken(req);
        if (token !== debugToken && token !== uiToken) return sendJson(res, 401, { error: "unauthorized" });
        return sendJson(res, 200, { services: store.getServicesList(), server_time: new Date().toISOString() });
      }
      if (method === "GET" && pathname === "/api/v1/environments/list") {
        const token = getBearerToken(req);
        if (token !== debugToken && token !== uiToken) return sendJson(res, 401, { error: "unauthorized" });
        return sendJson(res, 200, { services: store.getEnvironmentServicesList(), server_time: new Date().toISOString() });
      }

      const serviceTagSetMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/services\/tags$/);
      if (method === "PUT" && serviceTagSetMatch) {
        const token = getBearerToken(req);
        if (token !== debugToken && token !== uiToken) return sendJson(res, 401, { error: "unauthorized" });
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
        const token = getBearerToken(req);
        if (token !== debugToken && token !== uiToken) return sendJson(res, 401, { error: "unauthorized" });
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

      const serviceDeleteMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/services$/);
      if (method === "DELETE" && serviceDeleteMatch) {
        const token = getBearerToken(req);
        if (token !== debugToken && token !== uiToken) return sendJson(res, 401, { error: "unauthorized" });
        const serviceType = url.searchParams.get("service_type") || "";
        const instanceKey = url.searchParams.get("instance_key") || "";
        if (!serviceType || !instanceKey) return sendJson(res, 400, { error: "service_type_and_instance_key_required" });
        const result = store.deleteServiceInstance(serviceDeleteMatch[1], serviceType, instanceKey);
        return sendJson(res, 200, result);
      }

      const logFilesMatch = pathname.match(/^\/api\/v1\/agents\/([^/]+)\/services\/log-files$/);
      if (method === "GET" && logFilesMatch) {
        const token = getBearerToken(req);
        if (token !== debugToken && token !== uiToken) return sendJson(res, 401, { error: "unauthorized" });
        if (!logsS3Client || !logsBucket) return sendJson(res, 503, { error: "logs_s3_not_configured" });

        const agentId = decodeURIComponent(logFilesMatch[1]);
        const q = url.searchParams;
        const serviceType = q.get("service_type") || "";
        const instanceKey = q.get("instance_key") || "";
        if (!serviceType || !instanceKey) return sendJson(res, 400, { error: "service_type_and_instance_key_required" });

        const svc = store.getServiceInstance(agentId, serviceType, instanceKey);
        if (!svc) return sendJson(res, 404, { error: "unknown_service_instance" });

        const canonType = svc.service_type || serviceType;
        const canonKey = svc.instance_key != null ? svc.instance_key : instanceKey;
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
              const basename = path.posix.basename(o.Key.replace(/\\/g, "/"));
              if (!basename) continue;
              out.push({
                basename,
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
          files.sort((a, b) => String(a.basename).localeCompare(String(b.basename)));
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
        const token = getBearerToken(req);
        if (token !== debugToken && token !== uiToken) return sendJson(res, 401, { error: "unauthorized" });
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
        file = path.basename(file.trim());
        if (!file || file === "." || file === "..") return sendJson(res, 400, { error: "file_required" });

        const svc = store.getServiceInstance(agentId, serviceType, instanceKey);
        if (!svc) return sendJson(res, 404, { error: "unknown_service_instance" });

        const canonType = svc.service_type || serviceType;
        const canonKey = svc.instance_key != null ? svc.instance_key : instanceKey;
        const instanceKeySlashNorm = String(canonKey).replace(/\\/g, "/");
        const instanceKeyForKey = [String(canonKey)];
        if (instanceKeySlashNorm !== String(canonKey)) instanceKeyForKey.push(instanceKeySlashNorm);

        function buildKeyForInstanceKey(ik) {
          return buildLogObjectKey({
            prefix: logsPrefix,
            agentId,
            serviceType: canonType,
            instanceKey: ik,
            fileBasename: file,
          });
        }

        try {
          let key = buildKeyForInstanceKey(instanceKeyForKey[0]);
          let head;
          try {
            head = await logsS3Client.send(new HeadObjectCommand({ Bucket: logsBucket, Key: key }));
          } catch (he) {
            const sc = he && he.$metadata && he.$metadata.httpStatusCode;
            if (sc === 404 && instanceKeyForKey.length > 1) {
              const altKey = buildKeyForInstanceKey(instanceKeyForKey[1]);
              try {
                head = await logsS3Client.send(new HeadObjectCommand({ Bucket: logsBucket, Key: altKey }));
                key = altKey;
              } catch (he2) {
                const sc2 = he2 && he2.$metadata && he2.$metadata.httpStatusCode;
                if (sc2 === 404) {
                  return sendJson(res, 404, {
                    error: "log_not_in_s3",
                    key,
                    alt_key: altKey,
                    hint: "Ensure agent-service LOG_UPLOAD_S3_* matches control-plane CONTROL_PLANE_LOGS_S3_* and the log file basename is correct",
                  });
                }
                throw he2;
              }
            } else if (sc === 404) {
              return sendJson(res, 404, {
                error: "log_not_in_s3",
                key,
                hint: "Ensure agent-service LOG_UPLOAD_S3_* matches control-plane CONTROL_PLANE_LOGS_S3_* and the log file basename is correct",
              });
            } else {
              throw he;
            }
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

      if (method === "GET" && pathname === "/ui/log-viewer") {
        return servePublicFile(res, "log-viewer.html");
      }

      if (method === "GET" && pathname.startsWith("/public/")) {
        return servePublicFile(res, pathname.slice("/public/".length));
      }

      if (method === "GET" && (pathname === "/" || pathname === "/ui")) {
        return servePublicFile(res, "index.html");
      }

      return sendJson(res, 404, { error: "not_found" });
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      if (msg === "payload_too_large") return sendJson(res, 413, { error: "payload_too_large" });
      if (msg === "invalid_request") return sendJson(res, 400, { error: "invalid_request" });
      if (msg === "unauthorized") return sendJson(res, 401, { error: "unauthorized" });
      if (msg === "unknown_agent") return sendJson(res, 404, { error: "unknown_agent" });
      if (msg === "unknown_service_instance") return sendJson(res, 404, { error: "unknown_service_instance" });
      if (msg === "service_not_dead") return sendJson(res, 409, { error: "service_not_dead" });
      return sendJson(res, 500, { error: "internal_error", message: msg });
    }
  });

  server.listen(port, host, () => {
    // eslint-disable-next-line no-console
    console.log(`control-plane listening on http://${host}:${port}`);
    // eslint-disable-next-line no-console
    console.log(`control-plane state file: ${stateFile}`);
    // eslint-disable-next-line no-console
    console.log(`[config] safe=${JSON.stringify(config.safe())}`);
    // eslint-disable-next-line no-console
    console.log(`[config] trace=${JSON.stringify(config.trace())}`);
  });

  const flushTimer = setInterval(() => {
    try {
      store.flushToDisk();
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("control-plane flush failed:", e && e.message ? e.message : e);
    }
  }, stateFlushMs);

  process.on("SIGINT", () => {
    clearInterval(flushTimer);
    try { store.flushToDisk(); } catch {}
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    clearInterval(flushTimer);
    try { store.flushToDisk(); } catch {}
    process.exit(0);
  });
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e && e.message ? e.message : e);
  process.exit(1);
});

