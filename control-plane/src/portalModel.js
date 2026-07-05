const path = require("path");
const commandsPlatform = require(path.join(__dirname, "..", "..", "lib", "commands-platform.js"));

function displayHostname(hostFacts) {
  const hf = hostFacts && typeof hostFacts === "object" ? hostFacts : {};
  if (hf.display_hostname) return String(hf.display_hostname);
  if (hf.hostname) return String(hf.hostname);
  return null;
}

function hostMetrics(hostStatus, metricsPeaks) {
  const sys = hostStatus && hostStatus.system && typeof hostStatus.system === "object" ? hostStatus.system : null;
  if (!sys) return null;
  const peaks = metricsPeaks && typeof metricsPeaks === "object" ? metricsPeaks : {};
  const memory = sys.memory && typeof sys.memory === "object" ? sys.memory : null;
  let memoryPercent = null;
  if (memory?.total_bytes && memory.used_bytes != null) {
    memoryPercent = Math.round((memory.used_bytes / memory.total_bytes) * 100);
  }
  const cpuCurrent = sys.cpu_percent != null ? sys.cpu_percent : null;
  const cpuPeak = peaks.cpu_percent != null ? peaks.cpu_percent : cpuCurrent;
  const memPeak = peaks.memory_percent != null ? peaks.memory_percent : memoryPercent;
  return {
    cpu_percent: cpuCurrent,
    cpu_peak_percent: cpuPeak,
    memory,
    memory_peak_percent: memPeak,
    disk: Array.isArray(sys.disk) ? sys.disk : [],
    collected_at: sys.collected_at || null,
  };
}

function touchMetricsPeaks(rec, hostStatus) {
  const sys = hostStatus && hostStatus.system && typeof hostStatus.system === "object" ? hostStatus.system : null;
  if (!sys) return;
  const peaks =
    rec.metrics_peaks && typeof rec.metrics_peaks === "object"
      ? rec.metrics_peaks
      : { cpu_percent: null, memory_percent: null };

  if (sys.cpu_percent != null && Number.isFinite(sys.cpu_percent)) {
    const cpu = Math.round(sys.cpu_percent);
    peaks.cpu_percent = peaks.cpu_percent == null ? cpu : Math.max(peaks.cpu_percent, cpu);
  }
  const memory = sys.memory && typeof sys.memory === "object" ? sys.memory : null;
  if (memory?.total_bytes && memory.used_bytes != null) {
    const pct = Math.round((memory.used_bytes / memory.total_bytes) * 100);
    peaks.memory_percent = peaks.memory_percent == null ? pct : Math.max(peaks.memory_percent, pct);
  }
  rec.metrics_peaks = peaks;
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

function effectiveServiceStatus(rec, service, deadTimeoutMs, nowMs = Date.now()) {
  const s = service || {};
  const stored = String(s.status || "unknown").toLowerCase();

  if (stored === "missing" || stored === "dead") {
    return { status: stored, missing_since_at: s.missing_since_at || null };
  }

  if (agentConnectivityStatus(rec, deadTimeoutMs, nowMs) === "live") {
    return { status: stored, missing_since_at: s.missing_since_at || null };
  }

  const missingSinceAt = s.missing_since_at || s.last_seen_at || rec.last_seen_at || null;
  if (!missingSinceAt) {
    return { status: "dead", missing_since_at: null };
  }
  const missingSinceMs = Date.parse(missingSinceAt);
  const missingForMs = Number.isFinite(missingSinceMs) ? nowMs - missingSinceMs : deadTimeoutMs;
  const status = missingForMs >= deadTimeoutMs ? "dead" : "missing";
  return { status, missing_since_at: missingSinceAt };
}

function ec2InstanceTags(hostFacts) {
  const hf = hostFacts && typeof hostFacts === "object" ? hostFacts : {};
  const network = hf.network && typeof hf.network === "object" ? hf.network : {};
  const ec2 = network.ec2 && typeof network.ec2 === "object" ? network.ec2 : {};
  if (ec2.tags_available === false) return {};
  const tags = ec2.tags && typeof ec2.tags === "object" ? ec2.tags : {};
  return { ...tags };
}

function effectiveHostTags(rec) {
  const operatorTags = rec.tags && typeof rec.tags === "object" ? rec.tags : {};
  const ec2Tags = ec2InstanceTags(rec.host_facts);
  return { ...ec2Tags, ...operatorTags };
}

const HOST_PRODUCT_TAG_KEYS = ["app", "tgi-portal-service"];

function hostProductsFromTags(hostTags) {
  const ht = hostTags && typeof hostTags === "object" ? hostTags : {};
  const products = new Set();
  for (const key of HOST_PRODUCT_TAG_KEYS) {
    if (ht[key] != null && String(ht[key]).trim()) products.add(String(ht[key]));
  }
  if (!products.size) products.add("unassigned");
  return Array.from(products);
}

function hostEnvironmentsFromTags(hostTags) {
  const ht = hostTags && typeof hostTags === "object" ? hostTags : {};
  if (ht.environment != null && String(ht.environment).trim()) return [String(ht.environment)];
  return ["unassigned"];
}

function hostProducts(rec) {
  return hostProductsFromTags(effectiveHostTags(rec));
}

function hostEnvironments(rec) {
  return hostEnvironmentsFromTags(effectiveHostTags(rec));
}

function buildHostListItem(rec, opts) {
  const deadTimeoutMs = opts && opts.deadTimeoutMs ? opts.deadTimeoutMs : 90 * 1000;
  const nowMs = opts && opts.nowMs ? opts.nowMs : Date.now();
  const hf = rec.host_facts && typeof rec.host_facts === "object" ? rec.host_facts : {};
  const services = Array.isArray(rec.service_instances) ? rec.service_instances : [];
  const effectiveServices = services.map((s) => effectiveServiceStatus(rec, s, deadTimeoutMs, nowMs));

  return {
    agent_id: rec.agent_id,
    display_hostname: displayHostname(hf),
    agent_status: agentConnectivityStatus(rec, deadTimeoutMs, nowMs),
    os_family: hf.os_family || null,
    commands_platform: commandsPlatform.platformFromHostFacts(hf),
    tags: effectiveHostTags(rec),
    metrics: hostMetrics(rec.host_status, rec.metrics_peaks),
    gpu: null,
    service_counts: serviceCounts(effectiveServices),
    products: hostProducts(rec),
    environments: hostEnvironments(rec),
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

function buildServiceListItem(rec, service, opts) {
  const deadTimeoutMs = opts && opts.deadTimeoutMs ? opts.deadTimeoutMs : 90 * 1000;
  const nowMs = opts && opts.nowMs ? opts.nowMs : Date.now();
  const s = service || {};
  const hostTags = effectiveHostTags(rec);
  const tags = s.tags && typeof s.tags === "object" ? s.tags : {};
  const pm = s.process_metrics && typeof s.process_metrics === "object" ? s.process_metrics : null;
  const effective = effectiveServiceStatus(rec, s, deadTimeoutMs, nowMs);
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
    cognito_pools: Array.isArray(s.cognito_pools) ? s.cognito_pools : null,
    cognito_pools_error: s.cognito_pools_error || null,
    status: effective.status,
    heartbeat: s.last_seen_at || null,
    missing_since_at: effective.missing_since_at,
    last_started_at: s.last_started_at || null,
    process_metrics: pm,
    health: s.health && typeof s.health === "object" ? s.health : null,
    counters: s.counters && typeof s.counters === "object" ? s.counters : null,
  };
}

function buildHostServiceRow(rec, service, opts) {
  return buildServiceListItem(rec, service, opts);
}

module.exports = {
  displayHostname,
  hostMetrics,
  touchMetricsPeaks,
  effectiveHostTags,
  effectiveServiceStatus,
  buildHostListItem,
  buildHostDetail,
  buildHostServiceRow,
  buildServiceListItem,
};
