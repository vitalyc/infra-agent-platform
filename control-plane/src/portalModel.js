const path = require("path");
const commandsPlatform = require(path.join(__dirname, "..", "..", "lib", "commands-platform.js"));

function displayHostname(hostFacts) {
  const hf = hostFacts && typeof hostFacts === "object" ? hostFacts : {};
  if (hf.display_hostname) return String(hf.display_hostname);
  if (hf.hostname) return String(hf.hostname);
  return null;
}

function hostMetrics(hostStatus) {
  const sys = hostStatus && hostStatus.system && typeof hostStatus.system === "object" ? hostStatus.system : null;
  if (!sys) return null;
  return {
    cpu_percent: sys.cpu_percent != null ? sys.cpu_percent : null,
    memory: sys.memory && typeof sys.memory === "object" ? sys.memory : null,
    disk: Array.isArray(sys.disk) ? sys.disk : [],
    collected_at: sys.collected_at || null,
  };
}

function serviceCounts(services) {
  const counts = { live: 0, missing: 0, dead: 0 };
  for (const s of services) {
    const st = String(s.status || "unknown");
    if (st === "live" || st === "missing" || st === "dead") counts[st] += 1;
  }
  return counts;
}

function agentConnectivityStatus(rec, deadTimeoutMs, nowMs = Date.now()) {
  const lastSeenMs = rec.last_seen_at ? Date.parse(rec.last_seen_at) : NaN;
  const fresh = Number.isFinite(lastSeenMs) ? nowMs - lastSeenMs < deadTimeoutMs : false;
  return fresh ? "live" : "dead";
}

function hostProducts(rec) {
  const products = new Set();
  const hostTags = rec.tags && typeof rec.tags === "object" ? rec.tags : {};
  if (hostTags.product) products.add(String(hostTags.product));
  const services = Array.isArray(rec.service_instances) ? rec.service_instances : [];
  for (const s of services) {
    const tags = s.tags && typeof s.tags === "object" ? s.tags : {};
    if (tags.product) products.add(String(tags.product));
    const group = s.group && typeof s.group === "object" ? s.group : {};
    if (group.product) products.add(String(group.product));
  }
  return Array.from(products);
}

function buildHostListItem(rec, opts) {
  const deadTimeoutMs = opts && opts.deadTimeoutMs ? opts.deadTimeoutMs : 90 * 1000;
  const nowMs = opts && opts.nowMs ? opts.nowMs : Date.now();
  const hf = rec.host_facts && typeof rec.host_facts === "object" ? rec.host_facts : {};
  const services = Array.isArray(rec.service_instances) ? rec.service_instances : [];

  return {
    agent_id: rec.agent_id,
    display_hostname: displayHostname(hf),
    agent_status: agentConnectivityStatus(rec, deadTimeoutMs, nowMs),
    os_family: hf.os_family || null,
    commands_platform: commandsPlatform.platformFromHostFacts(hf),
    tags: rec.tags && typeof rec.tags === "object" ? rec.tags : {},
    metrics: hostMetrics(rec.host_status),
    gpu: null,
    service_counts: serviceCounts(services),
    products: hostProducts(rec),
    last_seen_at: rec.last_seen_at || null,
    agent_version: hf.agent_version || null,
  };
}

function buildHostDetail(rec, opts) {
  const base = buildHostListItem(rec, opts);
  const hf = rec.host_facts && typeof rec.host_facts === "object" ? rec.host_facts : {};
  return {
    ...base,
    host_facts: hf,
    host_status: rec.host_status && typeof rec.host_status === "object" ? rec.host_status : {},
    log_upload_status:
      rec.host_status && rec.host_status.log_upload && typeof rec.host_status.log_upload === "object"
        ? rec.host_status.log_upload
        : null,
  };
}

function resolveEnvironment(hostTags, serviceTags) {
  const tags = serviceTags && typeof serviceTags === "object" ? serviceTags : {};
  const ht = hostTags && typeof hostTags === "object" ? hostTags : {};
  if (tags.environment) return String(tags.environment);
  if (ht.environment) return String(ht.environment);
  return null;
}

function buildServiceListItem(rec, service) {
  const s = service || {};
  const hostTags = rec.tags && typeof rec.tags === "object" ? rec.tags : {};
  const tags = s.tags && typeof s.tags === "object" ? s.tags : {};
  const pm = s.process_metrics && typeof s.process_metrics === "object" ? s.process_metrics : null;
  return {
    host: rec.agent_id,
    display_hostname: displayHostname(rec.host_facts),
    host_tags: hostTags,
    service: s.service_type || "unknown",
    instance_key: s.instance_key || "?",
    version: s.version || null,
    pid: s.pid != null ? s.pid : null,
    tags,
    group: s.group && typeof s.group === "object" ? s.group : {},
    links: Array.isArray(s.links) ? s.links : [],
    environment: resolveEnvironment(hostTags, tags),
    install_root: s.install_root || null,
    config_roots: Array.isArray(s.config_roots) ? s.config_roots : [],
    config_files: Array.isArray(s.config_files) ? s.config_files : [],
    log_targets: Array.isArray(s.log_targets) ? s.log_targets : [],
    safe_config: s.safe_config && typeof s.safe_config === "object" ? s.safe_config : {},
    status: s.status || "unknown",
    heartbeat: s.last_seen_at || null,
    missing_since_at: s.missing_since_at || null,
    last_started_at: s.last_started_at || null,
    process_metrics: pm,
    health: s.health && typeof s.health === "object" ? s.health : null,
    counters: s.counters && typeof s.counters === "object" ? s.counters : null,
  };
}

function buildHostServiceRow(rec, service) {
  const s = service || {};
  const hostTags = rec.tags && typeof rec.tags === "object" ? rec.tags : {};
  const pm = s.process_metrics && typeof s.process_metrics === "object" ? s.process_metrics : null;
  return {
    agent_id: rec.agent_id,
    display_hostname: displayHostname(rec.host_facts),
    host_tags: hostTags,
    service_type: s.service_type || "unknown",
    instance_key: s.instance_key || "?",
    version: s.version || null,
    pid: s.pid || null,
    tags: s.tags && typeof s.tags === "object" ? s.tags : {},
    group: s.group && typeof s.group === "object" ? s.group : {},
    links: Array.isArray(s.links) ? s.links : [],
    install_root: s.install_root || null,
    config_roots: Array.isArray(s.config_roots) ? s.config_roots : [],
    config_files: Array.isArray(s.config_files) ? s.config_files : [],
    log_targets: Array.isArray(s.log_targets) ? s.log_targets : [],
    safe_config: s.safe_config && typeof s.safe_config === "object" ? s.safe_config : {},
    status: s.status || "unknown",
    last_seen_at: s.last_seen_at || null,
    last_started_at: s.last_started_at || null,
    process_metrics: pm,
    health: s.health && typeof s.health === "object" ? s.health : null,
  };
}

module.exports = {
  displayHostname,
  hostMetrics,
  buildHostListItem,
  buildHostDetail,
  buildHostServiceRow,
  buildServiceListItem,
};
