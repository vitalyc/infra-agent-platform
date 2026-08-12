/**
 * Normalized discovery provenance for service_instances in heartbeat.
 *
 * source:
 *   - app_register  — app self-registered via /v1/app/register
 *   - pm2           — discovered via pm2 jlist
 *   - process_scan  — matched by Windows process discovery rule
 */

const SOURCES = new Set(["app_register", "pm2", "process_scan"]);

function trimOrNull(value) {
  if (value == null) return null;
  const s = String(value).trim();
  return s ? s : null;
}

function inferSource(raw, tags) {
  const explicit = trimOrNull(raw && raw.source);
  if (explicit && SOURCES.has(explicit)) return explicit;

  const mode = trimOrNull(tags.discovery_mode);
  if (mode === "pm2") return "pm2";
  if (mode === "process_scan") return "process_scan";
  if (mode === "app_register") return "app_register";

  const method = trimOrNull(raw && raw.method);
  if (method === "pm2_jlist") return "pm2";
  if (method === "win32_process_scan") return "process_scan";
  if (method === "app_heartbeat" || method === "app_register") return "app_register";

  return "app_register";
}

function defaultMethod(source) {
  if (source === "pm2") return "pm2_jlist";
  if (source === "process_scan") return "win32_process_scan";
  return "app_heartbeat";
}

function defaultBy(source) {
  return source === "app_register" ? "app" : "agent-service";
}

/**
 * Build a stable discovery object for inventory payloads / heartbeat rows.
 * @param {object} opts
 * @param {object} [opts.raw] existing discovery blob
 * @param {object} [opts.tags]
 * @param {string|null} [opts.installRoot]
 * @param {string|null} [opts.instanceKey]
 * @param {string|null} [opts.agentId]
 * @param {string|null} [opts.executable]
 * @param {string|null} [opts.cwd]
 * @param {string|null} [opts.pm2Name]
 * @param {number|null} [opts.pmId]
 * @param {string|null} [opts.discoveredProcessName]
 * @param {string|null} [opts.observedAt]
 */
function buildDiscovery(opts) {
  const o = opts || {};
  const raw = o.raw && typeof o.raw === "object" ? o.raw : {};
  const tags = o.tags && typeof o.tags === "object" ? o.tags : {};
  const source = inferSource(raw, tags);
  const method = trimOrNull(raw.method) || defaultMethod(source);
  const by = trimOrNull(raw.by) || defaultBy(source);

  const executable =
    trimOrNull(o.executable) ||
    trimOrNull(raw.executable) ||
    (source === "process_scan" ? trimOrNull(o.instanceKey) : null);

  const cwd =
    trimOrNull(o.cwd) ||
    trimOrNull(raw.cwd) ||
    trimOrNull(o.installRoot) ||
    (source === "pm2" || source === "app_register" ? trimOrNull(o.instanceKey) : null);

  const pm2Name =
    trimOrNull(o.pm2Name) ||
    trimOrNull(raw.pm2_name) ||
    trimOrNull(tags.pm2_name) ||
    null;

  let pmId = o.pmId != null ? Number(o.pmId) : raw.pm_id != null ? Number(raw.pm_id) : null;
  if (pmId != null && !Number.isFinite(pmId)) pmId = null;

  return {
    source,
    method,
    by,
    pm2_name: pm2Name,
    pm_id: pmId,
    executable,
    cwd,
    discovered_process_name:
      trimOrNull(o.discoveredProcessName) ||
      trimOrNull(raw.discovered_process_name) ||
      trimOrNull(tags.discovered_process_name),
    observed_at: trimOrNull(o.observedAt) || trimOrNull(raw.observed_at),
    agent_id: trimOrNull(o.agentId) || trimOrNull(raw.agent_id),
  };
}

/** Ensure tags carry discovery_mode / integration aligned with discovery.source. */
function alignDiscoveryTags(tags, discovery) {
  const next = { ...(tags && typeof tags === "object" ? tags : {}) };
  const source = discovery && discovery.source ? discovery.source : "app_register";
  if (!trimOrNull(next.discovery_mode)) {
    next.discovery_mode = source;
  }
  if (!trimOrNull(next.integration)) {
    if (source === "pm2") next.integration = "pm2_only";
    else if (source === "process_scan") next.integration = "process_scan";
    else next.integration = "agent_integrated";
  }
  if (discovery && discovery.pm2_name && !trimOrNull(next.pm2_name)) {
    next.pm2_name = discovery.pm2_name;
  }
  if (discovery && discovery.discovered_process_name && !trimOrNull(next.discovered_process_name)) {
    next.discovered_process_name = discovery.discovered_process_name;
  }
  return next;
}

/** Resolve discovery for a store snapshot row (meta = register payload). */
function resolveDiscoveryForInstance(meta, instanceKey, agentId) {
  const m = meta && typeof meta === "object" ? meta : {};
  const tags = m.tags && typeof m.tags === "object" ? m.tags : {};
  return buildDiscovery({
    raw: m.discovery,
    tags,
    installRoot: m.install_root,
    instanceKey,
    agentId,
  });
}

/** Discovery source for an inventory snapshot row. */
function resolveRecordSource(rec) {
  const meta = rec && rec.meta && typeof rec.meta === "object" ? rec.meta : {};
  const tags = meta.tags && typeof meta.tags === "object" ? meta.tags : {};
  const discovery = meta.discovery && typeof meta.discovery === "object" ? meta.discovery : {};
  return inferSource(discovery, tags);
}

/**
 * Prefer richer provenance when the same OS PID appears under multiple keys.
 * Lower number = preferred. True app self-register beats PM2 aliases (even when
 * those aliases were mistakenly tagged agent_integrated / app_register).
 */
function correlationPriority(rec) {
  if (isTrueAppRegister(rec)) return 0;
  const source = resolveRecordSource(rec);
  if (source === "pm2" || source === "app_register") return 1;
  return 2;
}

/**
 * App actually self-registered via /v1/app/register (or heartbeat), not a PM2
 * row stamped with source=app_register / integration=agent_integrated.
 * Fake aliases look like: method=pm2_jlist, by=agent-service.
 */
function isTrueAppRegister(rec) {
  const meta = rec && rec.meta && typeof rec.meta === "object" ? rec.meta : {};
  const discovery = meta.discovery && typeof meta.discovery === "object" ? meta.discovery : {};
  const method = String(discovery.method || "").trim().toLowerCase();
  const by = String(discovery.by || "").trim().toLowerCase();
  if (method === "pm2_jlist") return false;
  if (by === "agent-service" && method !== "app_heartbeat" && method !== "app_register") return false;
  if (by === "app") return true;
  if (method === "app_heartbeat" || method === "app_register") return true;
  return resolveRecordSource(rec) === "app_register";
}

/** True app self-register (preferred inventory identity for a shared PID). */
function isAppIntegratedRecord(rec) {
  return isTrueAppRegister(rec);
}

/**
 * Stamp /v1/app/register|heartbeat payloads so PM2 correlation treats them as
 * true app ownership (and can overwrite same-PID PM2 aliases).
 */
function ensureAppRegisterProvenance(payload, opts = {}) {
  const p = payload && typeof payload === "object" ? { ...payload } : {};
  const heartbeat = Boolean(opts.heartbeat);
  const prevDiscovery = p.discovery && typeof p.discovery === "object" ? p.discovery : {};
  const prevTags = p.tags && typeof p.tags === "object" ? p.tags : {};
  p.discovery = {
    ...prevDiscovery,
    source: "app_register",
    method: heartbeat ? "app_heartbeat" : prevDiscovery.method || "app_register",
    by: "app",
  };
  p.tags = {
    ...prevTags,
    discovery_mode: "app_register",
    integration: "agent_integrated",
  };
  return p;
}

function inventoryKey(serviceType, instanceKey) {
  return `${serviceType}::${String(instanceKey || "").toLowerCase()}`;
}

module.exports = {
  buildDiscovery,
  alignDiscoveryTags,
  resolveDiscoveryForInstance,
  inferSource,
  resolveRecordSource,
  correlationPriority,
  isTrueAppRegister,
  isAppIntegratedRecord,
  ensureAppRegisterProvenance,
  inventoryKey,
};
