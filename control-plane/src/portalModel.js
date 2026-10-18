const path = require("path");
const commandsPlatform = require(path.join(__dirname, "..", "..", "lib", "commands-platform.js"));
const sleepWindows = require("./sleepWindows");
const metricEpisodes = require("./metricEpisodes");
const { uniqueMacs } = require("./macAddress");
const { classifyHostIpv4s, hostIpv4Candidates } = require("./ipv4");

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
    cpu_peak_at: peaks.cpu_at || null,
    cpu_peak_top: Array.isArray(peaks.cpu_top) ? peaks.cpu_top : [],
    memory,
    memory_peak_percent: memPeak,
    memory_peak_at: peaks.memory_at || null,
    memory_peak_top: Array.isArray(peaks.memory_top) ? peaks.memory_top : [],
    disk: Array.isArray(sys.disk) ? sys.disk : [],
    collected_at: sys.collected_at || null,
  };
}

/** @deprecated Prefer processHostMetrics after service upsert; kept for simple peak-only updates. */
function touchMetricsPeaks(rec, hostStatus) {
  metricEpisodes.enrichMetricsPeaks(rec, hostStatus, {
    nowIso: new Date().toISOString(),
    cpuTop: [],
    memTop: [],
  });
}

function serviceCounts(services) {
  const counts = { live: 0, missing: 0, dead: 0 };
  for (const s of services) {
    const st = String(s.status || "unknown");
    if (st === "live" || st === "missing" || st === "dead") counts[st] += 1;
  }
  return counts;
}

function sleepOf(opts) {
  return opts && opts.sleepWindow ? opts.sleepWindow : null;
}

function agentConnectivityStatus(rec, deadTimeoutMs, nowMs = Date.now(), sleepWindow = null) {
  const override = sleepWindows.connectivityOverride(sleepWindow, nowMs, rec && rec.last_seen_at, deadTimeoutMs);
  if (override) return override;
  const lastSeenMs = rec.last_seen_at ? Date.parse(rec.last_seen_at) : NaN;
  const fresh = Number.isFinite(lastSeenMs) ? nowMs - lastSeenMs < deadTimeoutMs : false;
  return fresh ? "live" : "dead";
}

function effectiveServiceStatus(rec, service, deadTimeoutMs, nowMs = Date.now(), sleepWindow = null) {
  const s = service || {};
  const stored = String(s.status || "unknown").toLowerCase();

  // Inventory is frozen for the window: missing heartbeats must not age services to dead.
  if (sleepWindows.connectivityOverride(sleepWindow, nowMs, rec && rec.last_seen_at, deadTimeoutMs) === "sleeping") {
    return { status: stored, missing_since_at: s.missing_since_at || null };
  }

  if (stored === "missing" || stored === "dead") {
    return { status: stored, missing_since_at: s.missing_since_at || null };
  }

  if (agentConnectivityStatus(rec, deadTimeoutMs, nowMs, sleepWindow) === "live") {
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

function configTagsFromHostFacts(hostFacts) {
  const hf = hostFacts && typeof hostFacts === "object" ? hostFacts : {};
  return hf.config_tags && typeof hf.config_tags === "object" ? hf.config_tags : {};
}

function trimTag(value) {
  if (value == null) return null;
  const s = String(value).trim();
  return s ? s : null;
}

/**
 * Environment priority (highest first):
 * AGENT_TAG_ENVIRONMENT > service.tags.environment > EC2 environment > ENVIRONMENT
 */
function resolveEnvironmentLabel({ agentTagEnvironment, serviceEnvironment, ec2Environment, nodeEnvironment } = {}) {
  return (
    trimTag(agentTagEnvironment) ||
    trimTag(serviceEnvironment) ||
    trimTag(ec2Environment) ||
    trimTag(nodeEnvironment) ||
    null
  );
}

function effectiveHostTags(rec) {
  const operatorTags = rec.tags && typeof rec.tags === "object" ? rec.tags : {};
  const ec2Tags = ec2InstanceTags(rec.host_facts);
  const cfg = configTagsFromHostFacts(rec.host_facts);

  const fromNodeEnv = {};
  const nodeEnv = trimTag(cfg.ENVIRONMENT);
  if (nodeEnv) fromNodeEnv.environment = nodeEnv;

  const fromAgentTag = {};
  const agentEnv = trimTag(cfg.AGENT_TAG_ENVIRONMENT);
  if (agentEnv) fromAgentTag.environment = agentEnv;
  const product = trimTag(cfg.AGENT_TAG_PRODUCT);
  if (product) fromAgentTag.product = product;
  const role = trimTag(cfg.AGENT_TAG_ROLE);
  if (role) fromAgentTag.role = role;
  const name = trimTag(cfg.AGENT_TAG_NAME);
  if (name) fromAgentTag.name = name;
  const client = trimTag(cfg.AGENT_TAG_CLIENT);
  if (client) fromAgentTag.client = client;

  // ENVIRONMENT < EC2 < AGENT_TAG_* < operator PUT tags
  return { ...fromNodeEnv, ...ec2Tags, ...fromAgentTag, ...operatorTags };
}

const HOST_PRODUCT_TAG_KEYS = ["product", "app", "tgi-portal-service"];

function hostProductsFromTags(hostTags) {
  const ht = hostTags && typeof hostTags === "object" ? hostTags : {};
  const products = new Set();
  for (const key of HOST_PRODUCT_TAG_KEYS) {
    const v = trimTag(ht[key]);
    if (v) products.add(v);
  }
  return products;
}

function hostEnvironmentsFromTags(hostTags) {
  const ht = hostTags && typeof hostTags === "object" ? hostTags : {};
  const envs = new Set();
  const env = trimTag(ht.environment);
  if (env) envs.add(env);
  return envs;
}

function serviceOwnProduct(service) {
  const s = service || {};
  const tags = s.tags && typeof s.tags === "object" ? s.tags : {};
  const group = s.group && typeof s.group === "object" ? s.group : {};
  return trimTag(tags.product) || trimTag(group.product);
}

function serviceOwnEnvironment(service) {
  const s = service || {};
  const tags = s.tags && typeof s.tags === "object" ? s.tags : {};
  return trimTag(tags.environment);
}

/**
 * Host products = non-dead service products (first) ∪ host/EC2 tags.
 * Application-level service tags take display priority; filter matches any value.
 * Set preserves insertion order and uniqueness.
 */
function hostProducts(rec, opts) {
  const deadTimeoutMs = opts && opts.deadTimeoutMs ? opts.deadTimeoutMs : 90 * 1000;
  const nowMs = opts && opts.nowMs ? opts.nowMs : Date.now();
  const products = new Set();

  for (const s of Array.isArray(rec.service_instances) ? rec.service_instances : []) {
    const effective = effectiveServiceStatus(rec, s, deadTimeoutMs, nowMs, sleepOf(opts));
    if (effective.status === "dead") continue;
    const product = serviceOwnProduct(s);
    if (product) products.add(product);
  }

  for (const product of hostProductsFromTags(effectiveHostTags(rec))) {
    products.add(product);
  }

  if (!products.size) products.add("unassigned");
  return Array.from(products);
}

/**
 * Host environments = non-dead service environments (first) ∪ host/EC2 tags.
 * Uses each service's own tags.environment only (no host-env fallback per service).
 */
function hostEnvironments(rec, opts) {
  const deadTimeoutMs = opts && opts.deadTimeoutMs ? opts.deadTimeoutMs : 90 * 1000;
  const nowMs = opts && opts.nowMs ? opts.nowMs : Date.now();
  const environments = new Set();

  for (const s of Array.isArray(rec.service_instances) ? rec.service_instances : []) {
    const effective = effectiveServiceStatus(rec, s, deadTimeoutMs, nowMs, sleepOf(opts));
    if (effective.status === "dead") continue;
    const env = serviceOwnEnvironment(s);
    if (env) environments.add(env);
  }

  for (const env of hostEnvironmentsFromTags(effectiveHostTags(rec))) {
    environments.add(env);
  }

  if (!environments.size) environments.add("unassigned");
  return Array.from(environments);
}

/** Host workload class from injecto facts — not a product. */
function deriveHostType(injecto) {
  if (!injecto || typeof injecto !== "object") return "general";
  if (injecto.present || injecto.injecto_version) return "injecto";
  return "general";
}

/** Unique canonical MACs from heartbeat network.macs and/or interfaces[].mac. */
function hostMacs(hostFacts) {
  const hf = hostFacts && typeof hostFacts === "object" ? hostFacts : {};
  const network = hf.network && typeof hf.network === "object" ? hf.network : {};
  const raw = [];
  if (Array.isArray(network.macs)) {
    for (const m of network.macs) raw.push(m);
  }
  if (Array.isArray(network.interfaces)) {
    for (const row of network.interfaces) {
      if (row && row.mac) raw.push(row.mac);
    }
  }
  return uniqueMacs(raw);
}

function hostNetworkInput(rec) {
  const hf = rec && rec.host_facts && typeof rec.host_facts === "object" ? rec.host_facts : {};
  const network = hf.network && typeof hf.network === "object" ? hf.network : {};
  return {
    interfaces: network.interfaces,
    primary_ip: network.primary_ip,
    internal_ip: network.internal_ip,
    public_ip: network.public_ip,
    ec2: network.ec2,
    observed_client_ip: rec && rec.observed_client_ip,
  };
}

function hostIps(rec) {
  return classifyHostIpv4s(hostNetworkInput(rec));
}

function hostIpList(rec) {
  return hostIpv4Candidates(hostNetworkInput(rec));
}

function injectoSummaryFromFacts(hf) {
  const injecto = hf.injecto && typeof hf.injecto === "object" ? hf.injecto : null;
  const nvidia = injecto && Array.isArray(injecto.nvidia_gpus) ? injecto.nvidia_gpus : [];
  if (!injecto) return { injecto: null, nvidia };
  return {
    nvidia,
    injecto: {
      present: Boolean(injecto.present),
      injecto_version: injecto.injecto_version || null,
      medialook_version: injecto.medialook_version || null,
      medialook_plugin: injecto.medialook_plugin || null,
      bluefish_mode: injecto.bluefish_mode || null,
      bluefish_version: injecto.bluefish_version || null,
      nvidia_gpu_count: nvidia.length,
      collected_at: injecto.collected_at || null,
    },
  };
}

function buildHostListItem(rec, opts) {
  const deadTimeoutMs = opts && opts.deadTimeoutMs ? opts.deadTimeoutMs : 90 * 1000;
  const nowMs = opts && opts.nowMs ? opts.nowMs : Date.now();
  const sleepWindow = sleepOf(opts);
  const hf = rec.host_facts && typeof rec.host_facts === "object" ? rec.host_facts : {};
  const services = Array.isArray(rec.service_instances) ? rec.service_instances : [];
  const effectiveServices = services.map((s) => effectiveServiceStatus(rec, s, deadTimeoutMs, nowMs, sleepWindow));
  const { injecto: injectoSummary, nvidia } = injectoSummaryFromFacts(hf);
  const network = hf.network && typeof hf.network === "object" ? hf.network : {};
  const ec2 = network.ec2 && typeof network.ec2 === "object" ? network.ec2 : {};
  const ec2InstanceId = typeof ec2.instance_id === "string" && ec2.instance_id.trim() ? ec2.instance_id.trim() : null;
  const ips = hostIps(rec);

  return {
    agent_id: rec.agent_id,
    display_hostname: displayHostname(hf),
    ec2_instance_id: ec2InstanceId,
    macs: hostMacs(hf),
    internal_ip: ips.internal_ip,
    public_ip: ips.public_ip,
    agent_status: agentConnectivityStatus(rec, deadTimeoutMs, nowMs, sleepWindow),
    sleep: sleepWindows.hostSleepView(sleepWindow, nowMs),
    os_family: hf.os_family || null,
    commands_platform: commandsPlatform.platformFromHostFacts(hf),
    tags: effectiveHostTags(rec),
    metrics: hostMetrics(rec.host_status, rec.metrics_peaks),
    gpu: nvidia.length
      ? { count: nvidia.length, labels: nvidia.slice(0, 4) }
      : null,
    injecto: injectoSummary,
    host_type: deriveHostType(injectoSummary),
    service_counts: serviceCounts(effectiveServices),
    alert_counts: metricEpisodes.alertCounts(rec.metric_events, nowMs),
    products: hostProducts(rec, opts),
    environments: hostEnvironments(rec, opts),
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

function resolveEnvironment(hostTags, serviceTags, hostFacts) {
  const tags = serviceTags && typeof serviceTags === "object" ? serviceTags : {};
  const cfg = configTagsFromHostFacts(hostFacts);
  const ec2 = ec2InstanceTags(hostFacts);
  return resolveEnvironmentLabel({
    agentTagEnvironment: cfg.AGENT_TAG_ENVIRONMENT,
    serviceEnvironment: tags.environment,
    ec2Environment: ec2.environment,
    nodeEnvironment: cfg.ENVIRONMENT,
  });
}

function buildServiceListItem(rec, service, opts) {
  const deadTimeoutMs = opts && opts.deadTimeoutMs ? opts.deadTimeoutMs : 90 * 1000;
  const nowMs = opts && opts.nowMs ? opts.nowMs : Date.now();
  const s = service || {};
  const hostTags = effectiveHostTags(rec);
  const tags = s.tags && typeof s.tags === "object" ? s.tags : {};
  const pm = s.process_metrics && typeof s.process_metrics === "object" ? s.process_metrics : null;
  const effective = effectiveServiceStatus(rec, s, deadTimeoutMs, nowMs, sleepOf(opts));
  const sharedFromHost =
    opts && opts.sharedPidSet instanceof Set && s.pid != null
      ? opts.sharedPidSet.has(Number(s.pid))
      : false;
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
    environment: resolveEnvironment(hostTags, tags, rec.host_facts) || "unassigned",
    install_root: s.install_root || null,
    config_roots: Array.isArray(s.config_roots) ? s.config_roots : [],
    config_files: Array.isArray(s.config_files) ? s.config_files : [],
    log_targets: Array.isArray(s.log_targets) ? s.log_targets : [],
    safe_config: s.safe_config && typeof s.safe_config === "object" ? s.safe_config : {},
    cognito_pools: Array.isArray(s.cognito_pools) ? s.cognito_pools : null,
    cognito_pools_error: s.cognito_pools_error || null,
    discovery: s.discovery && typeof s.discovery === "object" ? s.discovery : null,
    shared_pid: Boolean(s.shared_pid) || sharedFromHost,
    status: effective.status,
    heartbeat: s.last_seen_at || null,
    missing_since_at: effective.missing_since_at,
    last_started_at: s.last_started_at || null,
    process_metrics: pm,
    health: s.health && typeof s.health === "object" ? s.health : null,
    counters: s.counters && typeof s.counters === "object" ? s.counters : null,
  };
}

/** PIDs that appear on more than one non-dead service instance for a host. */
function sharedPidSetForHost(rec, opts) {
  const deadTimeoutMs = opts && opts.deadTimeoutMs ? opts.deadTimeoutMs : 90 * 1000;
  const nowMs = opts && opts.nowMs ? opts.nowMs : Date.now();
  const counts = new Map();
  for (const s of Array.isArray(rec.service_instances) ? rec.service_instances : []) {
    const effective = effectiveServiceStatus(rec, s, deadTimeoutMs, nowMs, sleepOf(opts));
    if (effective.status === "dead") continue;
    const pid = s.pid != null ? Number(s.pid) : NaN;
    if (!Number.isFinite(pid) || pid <= 0) continue;
    counts.set(pid, (counts.get(pid) || 0) + 1);
  }
  const shared = new Set();
  for (const [pid, n] of counts.entries()) {
    if (n > 1) shared.add(pid);
  }
  return shared;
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
  resolveEnvironmentLabel,
  buildHostListItem,
  buildHostDetail,
  buildHostServiceRow,
  buildServiceListItem,
  sharedPidSetForHost,
  hostProducts,
  hostEnvironments,
  deriveHostType,
  hostMacs,
  hostIps,
  hostIpList,
};
