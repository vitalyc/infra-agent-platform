const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { S3Client, GetObjectCommand, HeadObjectCommand } = require("@aws-sdk/client-s3");
const { buildLogObjectKey } = require(path.join(__dirname, "..", "..", "lib", "logs-s3.js"));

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

function sendHtml(res, status, html) {
  const data = Buffer.from(html, "utf8");
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Content-Length", data.length);
  res.end(data);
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

    // Mark disappeared services as missing/dead; optionally clean them up.
    for (const [k, s] of existingMap.entries()) {
      if (seen.has(k)) continue;
      const missingSinceAt = s.missing_since_at || nowIso;
      const missingSinceMs = Date.parse(missingSinceAt);
      const missingForMs = Number.isNaN(missingSinceMs) ? 0 : nowMs - missingSinceMs;
      const status = missingForMs >= this.deadTimeoutMs ? "dead" : "missing";

      // Cleanup long-dead entries to keep inventory bounded.
      if (this.cleanupTimeoutMs > 0 && missingForMs >= this.cleanupTimeoutMs) {
        existingMap.delete(k);
        this.markDirty();
        continue;
      }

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
}

async function main() {
  const host = process.env.CONTROL_PLANE_BIND || "127.0.0.1";
  const port = Number(process.env.CONTROL_PLANE_PORT || 8090);
  const debugToken = process.env.CONTROL_PLANE_DEBUG_TOKEN || "debug-token";
  const uiToken = process.env.CONTROL_PLANE_UI_TOKEN || debugToken;
  const deadTimeoutMs = Number(process.env.CONTROL_PLANE_SERVICE_DEAD_TIMEOUT_MS || 90 * 1000);
  const cleanupTimeoutMs = Number(process.env.CONTROL_PLANE_SERVICE_CLEANUP_TIMEOUT_MS || 10 * 60 * 1000);
  const stateFile = process.env.CONTROL_PLANE_STATE_FILE || path.join(process.cwd(), "data", "control-plane-state.json");
  const stateFlushMs = Number(process.env.CONTROL_PLANE_STATE_FLUSH_MS || 5000);

  const store = new Store({ deadTimeoutMs, cleanupTimeoutMs, stateFile, flushIntervalMs: stateFlushMs });
  store.loadFromDisk();

  const logsBucket = (process.env.CONTROL_PLANE_LOGS_S3_BUCKET || "").trim() || null;
  const logsRegion = (process.env.CONTROL_PLANE_LOGS_S3_REGION || process.env.AWS_REGION || "us-east-1").trim();
  const logsPrefix = (process.env.CONTROL_PLANE_LOGS_S3_PREFIX || "infra-agent-logs").replace(/^\/+|\/+$/g, "");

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

  function buildUiHtml() {
    const uiBuild = "2026-04-16-ui-smooth-refresh-v1";
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Control Plane MVP</title>
  <link rel="stylesheet" href="https://cdn.datatables.net/1.13.8/css/jquery.dataTables.min.css" />
  <link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css" rel="stylesheet" />
  <style>
    body { font-family: Segoe UI, Arial, sans-serif; margin: 20px; color: #1a1a1a; max-width: 1400px; }
    h1 { margin: 0 0 6px; }
    p { margin: 8px 0; }
    .muted { color: #666; font-size: 12px; }
    .bar { display: flex; gap: 8px; align-items: center; margin: 12px 0; flex-wrap: wrap; }
    input { padding: 6px 8px; min-width: 320px; }
    button { padding: 6px 12px; cursor: pointer; }
    button.env-toggle { padding: 3px 10px; }
    .tabs {
      display: flex;
      flex-wrap: wrap;
      gap: 10px 12px;
      margin: 14px 0;
      align-items: center;
      justify-content: flex-start;
      padding: 10px 12px;
      background: #f8f9fb;
      border: 1px solid #e5e7eb;
      border-radius: 8px;
    }
    .tabs-left { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; flex: 0 0 auto; }
    .tabs-right {
      display: inline-flex;
      gap: 6px;
      align-items: center;
      flex-wrap: wrap;
      justify-content: flex-start;
      flex: 0 0 auto;
      width: auto;
      max-width: 100%;
      margin-left: auto;
      overflow: visible;
      padding-bottom: 0;
    }
    .env-toggle {
      appearance: none;
      -webkit-appearance: none;
      font: inherit;
      font-size: 11px;
      line-height: 1.3;
      border: 1px solid #d1d5db;
      border-radius: 999px;
      padding: 2px 10px;
      background: #fff;
      color: #111827;
      white-space: nowrap;
      cursor: pointer;
      user-select: none;
      flex: 0 0 auto;
      max-width: 120px;
      min-width: 0;
      min-height: 22px;
      box-sizing: border-box;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      overflow-x: hidden;
      overflow-y: visible;
      text-overflow: ellipsis;
    }
    .env-toggle.active {
      background: #e9f1ff;
      border-color: #9ec1ff;
      color: #0b3d91;
    }
    .env-filter-wrap {
      display: inline-flex;
      flex-wrap: wrap;
      gap: 4px;
      align-items: center;
      flex: 0 0 auto;
      width: auto;
      max-width: 100%;
    }
    .tab-btn { border: 1px solid #ddd; background: #f7f7f7; border-radius: 6px; padding: 6px 14px; }
    .tab-btn.active { background: #e9f1ff; border-color: #9ec1ff; }
    .view { display: none; }
    .view.active { display: block; }
    .small { font-size: 12px; }
    .badge { display: inline-block; padding: 2px 7px; border-radius: 10px; font-size: 12px; }
    .badge.live { background: #e8f7ec; color: #147a2e; }
    .badge.missing { background: #fff4e5; color: #9a6700; }
    .badge.dead { background: #fdecec; color: #b42318; }
  </style>
</head>
<body>
  <h1>Control Plane MVP</h1>
  <p class="muted">Hosts / Services / Environments</p>
  <p class="small muted">UI build: ${uiBuild}</p>
  <div class="bar">
    <label for="token">UI token:</label>
    <input id="token" type="password" placeholder="Enter CONTROL_PLANE_UI_TOKEN" />
    <button id="saveToken">Save token</button>
    <button id="refresh">Refresh</button>
    <span id="status" class="small muted"></span>
  </div>
  <div class="tabs">
    <div class="tabs-left">
      <button class="tab-btn active" data-view="hostsView">Hosts</button>
      <button class="tab-btn" data-view="servicesView">Services</button>
      <button class="tab-btn" data-view="envView">Environment</button>
    </div>
    <div class="tabs-right">
      <span class="small muted">Environment:</span>
      <button type="button" class="env-toggle env-all active" id="envAllBtn">all</button>
      <span id="envFilters" class="env-filter-wrap"></span>
    </div>
  </div>
  <div id="hostsView" class="view active">
    <table id="hostsTable" class="display" style="width:100%">
      <thead><tr><th>Host</th><th>Tags</th><th>Services (with heartbeat + tags)</th><th>Status</th><th>Count</th><th>Last Seen</th></tr></thead>
      <tbody></tbody>
    </table>
  </div>
  <div id="servicesView" class="view">
    <table id="servicesTable" class="display" style="width:100%">
      <thead><tr><th>Service</th><th>Host</th><th>PID</th><th>Tags</th><th>Groups</th><th>Links</th><th>Status</th><th>Heartbeat</th><th>Edit</th></tr></thead>
      <tbody></tbody>
    </table>
  </div>
  <div id="envView" class="view">
    <table id="envTable" class="display" style="width:100%">
      <thead><tr><th>Environment</th><th>Service</th><th>Host</th><th>PID</th><th>Tags</th><th>Groups</th><th>Links</th><th>Status</th><th>Heartbeat</th><th>Edit</th></tr></thead>
      <tbody></tbody>
    </table>
  </div>
  <div class="modal fade" id="editServiceModal" tabindex="-1" aria-labelledby="editServiceModalLabel" aria-hidden="true">
    <div class="modal-dialog modal-lg">
      <div class="modal-content">
        <div class="modal-header">
          <h5 class="modal-title" id="editServiceModalLabel">Edit groups & links</h5>
          <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Close"></button>
        </div>
        <div class="modal-body">
          <form id="editServiceForm" class="needs-validation" novalidate>
            <div class="mb-3">
              <label for="editProduct" class="form-label small mb-1">Product</label>
              <input type="text" class="form-control form-control-sm" id="editProduct" placeholder="e.g. renderbox">
            </div>
            <div class="mb-3">
              <label for="editClient" class="form-label small mb-1">Client</label>
              <input type="text" class="form-control form-control-sm" id="editClient" placeholder="e.g. acme-prod">
            </div>
            <div class="mb-2 d-flex align-items-center justify-content-between">
              <span class="small fw-semibold">Links</span>
              <button type="button" class="btn btn-sm btn-outline-secondary" id="addLinkRowBtn">Add link</button>
            </div>
            <div class="table-responsive border rounded">
              <table class="table table-sm mb-0">
                <thead class="table-light">
                  <tr class="small">
                    <th style="width: 25%;">Label</th>
                    <th style="width: 60%;">URL</th>
                    <th style="width: 15%;"></th>
                  </tr>
                </thead>
                <tbody id="linksTableBody"></tbody>
              </table>
            </div>
          </form>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-sm btn-outline-secondary" data-bs-dismiss="modal">Cancel</button>
          <button type="button" class="btn btn-sm btn-primary" id="saveServiceMetaBtn">Save</button>
        </div>
      </div>
    </div>
  </div>
  <script src="https://code.jquery.com/jquery-3.7.1.min.js"></script>
  <script src="https://cdn.datatables.net/1.13.8/js/jquery.dataTables.min.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js"></script>
  <script>
    const tokenInput = document.getElementById("token");
    const saveBtn = document.getElementById("saveToken");
    const refreshBtn = document.getElementById("refresh");
    const status = document.getElementById("status");
    const tabButtons = Array.from(document.querySelectorAll(".tab-btn"));
    const views = Array.from(document.querySelectorAll(".view"));
    const envFilters = document.getElementById("envFilters");
    const envAllBtn = document.getElementById("envAllBtn");
    const tokenKey = "control-plane-ui-token";
    const envFilterKey = "control-plane-env-filter";
    tokenInput.value = localStorage.getItem(tokenKey) || "";
    let hostsTable = null, servicesTable = null, envTable = null;
    let currentToken = "";
    let selectedEnvironments = new Set(JSON.parse(localStorage.getItem(envFilterKey) || "[]"));
    let lastEnvFilterSig = "";
    let lastUiSnapshot = "";
    let editModal = null;
    let editHost = "", editServiceType = "", editInstanceKey = "";
    const editProductInput = document.getElementById("editProduct");
    const editClientInput = document.getElementById("editClient");
    const linksTableBody = document.getElementById("linksTableBody");
    const addLinkRowBtn = document.getElementById("addLinkRowBtn");
    const saveServiceMetaBtn = document.getElementById("saveServiceMetaBtn");

    function setStatus(text, cls) { status.textContent = text; status.className = "small " + (cls || "muted"); }
    function esc(v) { return String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
    function badge(v) { const cls = v || "dead"; return "<span class='badge " + esc(cls) + "'>" + esc(cls) + "</span>"; }
    function formatTags(tags) { if (!tags || typeof tags !== "object") return "-"; const e = Object.entries(tags); return e.length ? e.map(([k,v]) => esc(k + "=" + v)).join(", ") : "-"; }
    function formatLinks(links) { if (!Array.isArray(links) || !links.length) return "-"; return links.map((lnk) => "<a href='" + esc(lnk.url || "#") + "' target='_blank' rel='noopener noreferrer'>" + esc(lnk.label || lnk.url || "link") + "</a>").join(", "); }
    function toSafeLinksArray(raw) {
      if (!Array.isArray(raw)) return [];
      return raw.map((lnk) => ({
        label: lnk && lnk.label != null ? String(lnk.label) : "",
        url: lnk && lnk.url != null ? String(lnk.url) : ""
      })).filter((lnk) => lnk.label || lnk.url);
    }
    function resolveEnv(serviceRow, hostTags) {
      const svcEnv = serviceRow && serviceRow.tags && serviceRow.tags.environment ? String(serviceRow.tags.environment) : "";
      const hostEnv = hostTags && hostTags.environment ? String(hostTags.environment) : "";
      return svcEnv || hostEnv || "unassigned";
    }
    function envAllowed(env) {
      if (selectedEnvironments.size === 0) return true;
      return selectedEnvironments.has(String(env || "unassigned"));
    }
    function persistEnvFilter() {
      localStorage.setItem(envFilterKey, JSON.stringify(Array.from(selectedEnvironments)));
    }

    function syncEnvFilterUi() {
      const showAll = selectedEnvironments.size === 0;
      envAllBtn.classList.toggle("active", showAll);
      Array.from(document.querySelectorAll(".env-filter-btn")).forEach((btn) => {
        const v = btn.getAttribute("data-env") || "";
        btn.classList.toggle("active", !showAll && selectedEnvironments.has(v));
      });
    }

    function onEnvChipClick(envVal) {
      const v = envVal || "";
      if (!v) return;
      if (selectedEnvironments.has(v)) selectedEnvironments.delete(v);
      else selectedEnvironments.add(v);
      persistEnvFilter();
      syncEnvFilterUi();
      lastUiSnapshot = "";
      load({ silent: true });
    }

    function bindEnvFilterButtons() {
      envFilters.querySelectorAll(".env-filter-btn").forEach((btn) => {
        btn.addEventListener("click", () => onEnvChipClick(btn.getAttribute("data-env") || ""));
      });
    }

    function buildEnvFilterOptions(envRows) {
      const envSet = new Set((envRows || []).map((r) => String(r.environment || "unassigned")));
      const sig = Array.from(envSet).sort().join("\\n");
      const current = new Set(selectedEnvironments);
      const pruned = new Set();
      for (const v of current) {
        if (envSet.has(v)) pruned.add(v);
      }
      selectedEnvironments = pruned;
      if (selectedEnvironments.size === 0) persistEnvFilter();
      syncEnvFilterUi();
      if (sig === lastEnvFilterSig) return;
      lastEnvFilterSig = sig;
      envFilters.innerHTML = Array.from(envSet).sort().map((env) =>
        "<button type='button' class='env-toggle env-filter-btn' data-env='" + esc(env) + "'>" + esc(env) + "</button>"
      ).join("");
      syncEnvFilterUi();
      bindEnvFilterButtons();
    }

    function upsertHostsTable(hosts) {
      const rows = (hosts || []).filter((h) => {
        const services = Array.isArray(h.services) ? h.services : [];
        return services.some((s) => envAllowed(resolveEnv(s, h.tags || {})));
      }).map((h) => {
        const servicesHtml = (h.services || []).map((s) => "<div>" + esc(s.service_type) + "(" + esc(s.instance_key) + ") pid=" + esc(s.pid == null ? "-" : s.pid) + " " + badge(s.status) + " <span class='small'>hb: " + esc(s.last_seen_at || "-") + " tags: " + formatTags(s.tags) + "</span></div>").join("");
        const c = h.status_counters || {};
        const active = (c.live || 0) + (c.missing || 0);
        const total = h.service_count || 0;
        return { host: h.agent_id || "-", tags: formatTags(h.tags), services: servicesHtml || "-", status: "live: " + (c.live || 0) + ", missing: " + (c.missing || 0) + ", dead: " + (c.dead || 0), count: active + "/" + total, last_seen: h.last_seen_at || "-" };
      });
      if (!hostsTable) hostsTable = $("#hostsTable").DataTable({ data: rows, columns: [{data:"host"},{data:"tags"},{data:"services"},{data:"status"},{data:"count"},{data:"last_seen"}], order:[[0,"asc"]], pageLength:25, deferRender:true });
      else { hostsTable.clear(); hostsTable.rows.add(rows); hostsTable.draw(false); }
    }

    function upsertServicesTable(services) {
      const rows = (services || []).filter((s) => envAllowed(resolveEnv(s, s.host_tags || {}))).map((s) => ({
        service: (s.service || "unknown") + "(" + (s.instance_key || "?") + ")",
        host: s.host || "-",
        pid: s.pid == null ? "-" : String(s.pid),
        tags: formatTags(s.tags),
        groups: "product=" + ((s.group && s.group.product) || "-") + ", client=" + ((s.group && s.group.client) || "-"),
        links: formatLinks(s.links),
        status: badge(s.status || "unknown"),
        heartbeat: s.heartbeat || "-",
        _service_type: s.service || "unknown",
        _instance_key: s.instance_key || "?",
        edit: "<button class='btn btn-xs btn-sm btn-outline-primary edit-service' data-host='" + esc(s.host || "") + "' data-service='" + esc(s.service || "") + "' data-key='" + esc(s.instance_key || "") + "' data-product='" + esc((s.group && s.group.product) || "") + "' data-client='" + esc((s.group && s.group.client) || "") + "' data-links='" + esc(JSON.stringify(toSafeLinksArray(s.links || []))) + "'>Edit</button>"
      }));
      if (!servicesTable) servicesTable = $("#servicesTable").DataTable({ data: rows, columns: [{data:"service"},{data:"host"},{data:"pid"},{data:"tags"},{data:"groups"},{data:"links"},{data:"status"},{data:"heartbeat"},{data:"edit"}], order:[[0,"asc"]], pageLength:25, deferRender:true });
      else { servicesTable.clear(); servicesTable.rows.add(rows); servicesTable.draw(false); }
    }

    function upsertEnvTable(rowsIn) {
      const rows = (rowsIn || []).filter((s) => envAllowed(s.environment || "unassigned")).map((s) => ({
        environment: s.environment || "unassigned",
        service: (s.service || "unknown") + "(" + (s.instance_key || "?") + ")",
        host: s.host || "-",
        pid: s.pid == null ? "-" : String(s.pid),
        tags: formatTags(s.tags),
        groups: "product=" + ((s.group && s.group.product) || "-") + ", client=" + ((s.group && s.group.client) || "-"),
        links: formatLinks(s.links),
        status: badge(s.status || "unknown"),
        heartbeat: s.heartbeat || "-",
        edit: "<button class='btn btn-xs btn-sm btn-outline-primary edit-service' data-host='" + esc(s.host || "") + "' data-service='" + esc(s.service || "") + "' data-key='" + esc(s.instance_key || "") + "' data-product='" + esc((s.group && s.group.product) || "") + "' data-client='" + esc((s.group && s.group.client) || "") + "' data-links='" + esc(JSON.stringify(toSafeLinksArray(s.links || []))) + "'>Edit</button>"
      }));
      if (!envTable) envTable = $("#envTable").DataTable({ data: rows, columns: [{data:"environment"},{data:"service"},{data:"host"},{data:"pid"},{data:"tags"},{data:"groups"},{data:"links"},{data:"status"},{data:"heartbeat"},{data:"edit"}], order:[[0,"asc"],[1,"asc"]], pageLength:25, deferRender:true });
      else { envTable.clear(); envTable.rows.add(rows); envTable.draw(false); }
    }

    function ensureEditModal() {
      if (editModal) return editModal;
      const el = document.getElementById("editServiceModal");
      if (!el) return null;
      editModal = new bootstrap.Modal(el);
      return editModal;
    }

    function renderLinkRows(links) {
      linksTableBody.innerHTML = "";
      const arr = Array.isArray(links) && links.length ? links : [{ label: "", url: "" }];
      arr.forEach((lnk) => {
        const tr = document.createElement("tr");
        tr.className = "align-middle";
        tr.innerHTML =
          "<td><input type='text' class='form-control form-control-sm link-label' value='" + esc(lnk.label || "") + "' placeholder='UI, Logs, Metrics' /></td>" +
          "<td><input type='text' class='form-control form-control-sm link-url' value='" + esc(lnk.url || "") + "' placeholder='https://...'/></td>" +
          "<td class='text-end'><button type='button' class='btn btn-sm btn-outline-danger remove-link-row'>&times;</button></td>";
        linksTableBody.appendChild(tr);
      });
    }

    function collectLinksFromForm() {
      const rows = Array.from(linksTableBody.querySelectorAll("tr"));
      const result = [];
      rows.forEach((tr) => {
        const label = (tr.querySelector(".link-label") || {}).value || "";
        const url = (tr.querySelector(".link-url") || {}).value || "";
        if (label || url) result.push({ label, url });
      });
      return result;
    }

    function wireEditModalOnce() {
      if (!addLinkRowBtn || !saveServiceMetaBtn) return;
      addLinkRowBtn.addEventListener("click", () => {
        const current = collectLinksFromForm();
        current.push({ label: "", url: "" });
        renderLinkRows(current);
      });
      linksTableBody.addEventListener("click", (e) => {
        const t = e.target;
        if (t && t.classList && t.classList.contains("remove-link-row")) {
          const tr = t.closest("tr");
          if (tr) tr.remove();
        }
      });
      saveServiceMetaBtn.addEventListener("click", async () => {
        const modal = ensureEditModal();
        if (!modal) return;
        const product = editProductInput.value.trim();
        const client = editClientInput.value.trim();
        const links = collectLinksFromForm();
        try {
          const res = await fetch("/api/v1/agents/" + encodeURIComponent(editHost) + "/services/metadata", {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer " + currentToken,
            },
            body: JSON.stringify({
              service_type: editServiceType,
              instance_key: editInstanceKey,
              group: { product, client },
              links,
            }),
          });
          if (!res.ok) {
            setStatus("Edit failed: HTTP " + res.status, "err");
            return;
          }
          modal.hide();
          setStatus("Service metadata updated", "ok");
          await load({ silent: true });
        } catch (e) {
          setStatus("Edit failed: " + (e && e.message ? e.message : e), "err");
        }
      });
    }

    function openEditServiceModal(opts) {
      const modal = ensureEditModal();
      if (!modal) return;
      editHost = opts.host || "";
      editServiceType = opts.serviceType || "";
      editInstanceKey = opts.instanceKey || "";
      if (editProductInput) editProductInput.value = opts.product || "";
      if (editClientInput) editClientInput.value = opts.client || "";
      renderLinkRows(toSafeLinksArray(opts.links || []));
      document.getElementById("editServiceModalLabel").textContent =
        "Edit groups & links · " + (editServiceType || "?") + " (" + (editInstanceKey || "?") + ")";
      wireEditModalOnce();
      modal.show();
    }

    async function load(opts) {
      const silent = !!(opts && opts.silent);
      const token = tokenInput.value.trim();
      if (!token) return setStatus("Set token first", "err");
      currentToken = token;
      try {
        if (!silent) setStatus("Loading...", "muted");
        const headers = { Authorization: "Bearer " + token };
        const [hostsRes, servicesRes, envRes] = await Promise.all([
          fetch("/api/v1/hosts/summary", { headers }),
          fetch("/api/v1/services/list", { headers }),
          fetch("/api/v1/environments/list", { headers })
        ]);
        if (!hostsRes.ok || !servicesRes.ok || !envRes.ok) return setStatus("Request failed: HTTP " + [hostsRes.status, servicesRes.status, envRes.status].join(","), "err");
        const hostsData = await hostsRes.json();
        const servicesData = await servicesRes.json();
        const envData = await envRes.json();
        buildEnvFilterOptions(envData.services || []);
        const hostsAll = hostsData.hosts || [];
        const servicesAll = servicesData.services || [];
        const envAllRows = envData.services || [];
        const snapshot = JSON.stringify({
          hosts: hostsAll,
          services: servicesAll,
          env: envAllRows,
          filter: Array.from(selectedEnvironments).sort(),
        });
        if (silent && snapshot === lastUiSnapshot) return;
        lastUiSnapshot = snapshot;
        upsertHostsTable(hostsAll);
        upsertServicesTable(servicesAll);
        upsertEnvTable(envAllRows);
        const hostRows = (hostsAll || []).filter((h) => {
          const services = Array.isArray(h.services) ? h.services : [];
          return services.some((s) => envAllowed(resolveEnv(s, h.tags || {})));
        }).length;
        const svcRows = (servicesAll || []).filter((s) => envAllowed(resolveEnv(s, s.host_tags || {}))).length;
        const envRows = (envAllRows || []).filter((s) => envAllowed(s.environment || "unassigned")).length;
        const filterNote = selectedEnvironments.size ? (" | env filter: " + Array.from(selectedEnvironments).join(", ")) : "";
        setStatus("Updated at " + new Date().toLocaleTimeString() + " | rows: hosts " + hostRows + ", services " + svcRows + ", env " + envRows + filterNote, "ok");
      } catch (e) {
        setStatus("Request error: " + (e && e.message ? e.message : e), "err");
      }
    }

    saveBtn.addEventListener("click", () => { localStorage.setItem(tokenKey, tokenInput.value.trim()); setStatus("Token saved", "ok"); });
    envAllBtn.addEventListener("click", () => {
      selectedEnvironments = new Set();
      persistEnvFilter();
      syncEnvFilterUi();
      lastUiSnapshot = "";
      load({ silent: true });
    });
    refreshBtn.addEventListener("click", load);
    document.addEventListener("click", (e) => {
      const t = e.target;
      if (!(t instanceof HTMLElement)) return;
      if (t.classList.contains("edit-service")) {
        const host = t.getAttribute("data-host") || "";
        const service = t.getAttribute("data-service") || "";
        const key = t.getAttribute("data-key") || "";
        const product = t.getAttribute("data-product") || "";
        const client = t.getAttribute("data-client") || "";
        let links = [];
        const rawLinks = t.getAttribute("data-links") || "[]";
        try {
          links = JSON.parse(rawLinks);
        } catch (_) {
          links = [];
        }
        openEditServiceModal({ host, serviceType: service, instanceKey: key, product, client, links });
      }
    });
    tabButtons.forEach((btn) => btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-view");
      tabButtons.forEach((b) => b.classList.toggle("active", b === btn));
      views.forEach((v) => v.classList.toggle("active", v.id === target));
    }));
    if (!tokenInput.value && ${JSON.stringify(uiToken)}) { tokenInput.value = ${JSON.stringify(uiToken)}; localStorage.setItem(tokenKey, tokenInput.value); }
    load();
    setInterval(function () { load({ silent: true }); }, 5000);
  </script>
</body>
</html>`;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method || "").toUpperCase();
      const url = new URL(req.url, `http://${host}:${port}`);
      const pathname = url.pathname;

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

        const key = buildLogObjectKey({
          prefix: logsPrefix,
          agentId,
          serviceType,
          instanceKey,
          fileBasename: file,
        });

        try {
          let head;
          try {
            head = await logsS3Client.send(new HeadObjectCommand({ Bucket: logsBucket, Key: key }));
          } catch (he) {
            const sc = he && he.$metadata && he.$metadata.httpStatusCode;
            if (sc === 404) {
              return sendJson(res, 404, {
                error: "log_not_in_s3",
                key,
                hint: "Ensure agent-service LOG_UPLOAD_S3_* matches control-plane CONTROL_PLANE_LOGS_S3_* and the log file basename is correct",
              });
            }
            throw he;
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

      if (method === "GET" && (pathname === "/" || pathname === "/ui")) {
        return sendHtml(res, 200, buildUiHtml());
      }

      return sendJson(res, 404, { error: "not_found" });
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      if (msg === "payload_too_large") return sendJson(res, 413, { error: "payload_too_large" });
      if (msg === "invalid_request") return sendJson(res, 400, { error: "invalid_request" });
      if (msg === "unauthorized") return sendJson(res, 401, { error: "unauthorized" });
      if (msg === "unknown_agent") return sendJson(res, 404, { error: "unknown_agent" });
      if (msg === "unknown_service_instance") return sendJson(res, 404, { error: "unknown_service_instance" });
      return sendJson(res, 500, { error: "internal_error", message: msg });
    }
  });

  server.listen(port, host, () => {
    // eslint-disable-next-line no-console
    console.log(`control-plane listening on http://${host}:${port}`);
    // eslint-disable-next-line no-console
    console.log(`control-plane state file: ${stateFile}`);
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

