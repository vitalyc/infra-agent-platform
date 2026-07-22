const crypto = require("crypto");

const CPU_OPEN_THRESHOLD = 90;
const MEM_OPEN_THRESHOLD = 95;
const CONSECUTIVE_OPEN = 2;
const CONSECUTIVE_CLOSE = 2;
const TOP_N = 5;
const RING_MAX = 50;
const RING_TTL_MS = 72 * 60 * 60 * 1000;
const ALERT_24H_MS = 24 * 60 * 60 * 1000;

function clampPercentThreshold(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(100, Math.round(n)));
}

function memoryPercentFromSystem(sys) {
  const memory = sys && sys.memory && typeof sys.memory === "object" ? sys.memory : null;
  if (!memory?.total_bytes || memory.used_bytes == null) return null;
  if (!Number.isFinite(memory.total_bytes) || !Number.isFinite(memory.used_bytes) || memory.total_bytes <= 0) {
    return null;
  }
  return Math.round((memory.used_bytes / memory.total_bytes) * 100);
}

function serviceMetricScore(service, kind) {
  const pm = service && service.process_metrics && typeof service.process_metrics === "object" ? service.process_metrics : null;
  if (!pm) return null;
  if (kind === "cpu") {
    return pm.cpu_percent != null && Number.isFinite(pm.cpu_percent) ? Number(pm.cpu_percent) : null;
  }
  if (pm.memory_bytes != null && Number.isFinite(pm.memory_bytes)) {
    return Number(pm.memory_bytes);
  }
  return null;
}

function topServicesSnapshot(serviceInstances, kind, deadTimeoutMs, nowMs, effectiveStatusFn) {
  const rows = Array.isArray(serviceInstances) ? serviceInstances : [];
  const scored = [];
  for (const s of rows) {
    const status = effectiveStatusFn
      ? effectiveStatusFn(s)
      : { status: String(s.status || "unknown") };
    if (status.status === "dead") continue;
    const score = serviceMetricScore(s, kind);
    if (score == null) continue;
    const pm = s.process_metrics && typeof s.process_metrics === "object" ? s.process_metrics : {};
    const memoryMb =
      pm.memory_bytes != null && Number.isFinite(pm.memory_bytes)
        ? Math.round(Number(pm.memory_bytes) / (1024 * 1024))
        : null;
    scored.push({
      service_type: s.service_type || "unknown",
      instance_key: s.instance_key || "?",
      pid: s.pid != null ? Number(s.pid) : null,
      cpu_percent: pm.cpu_percent != null && Number.isFinite(pm.cpu_percent) ? Math.round(Number(pm.cpu_percent)) : null,
      memory_mb: memoryMb,
      counters: s.counters && typeof s.counters === "object" ? { ...s.counters } : null,
      _score: score,
    });
  }
  scored.sort((a, b) => b._score - a._score);
  return scored.slice(0, TOP_N).map(({ _score, ...rest }) => rest);
}

function serviceCountsFromInstances(serviceInstances, effectiveStatusFn) {
  const counts = { live: 0, missing: 0, dead: 0, fail: 0 };
  for (const s of Array.isArray(serviceInstances) ? serviceInstances : []) {
    const st = effectiveStatusFn ? String(effectiveStatusFn(s).status || "unknown") : String(s.status || "unknown");
    if (st === "live") counts.live += 1;
    else if (st === "missing") {
      counts.missing += 1;
      counts.fail += 1;
    } else if (st === "dead") {
      counts.dead += 1;
      counts.fail += 1;
    }
  }
  return { live: counts.live, fail: counts.fail, missing: counts.missing };
}

function newEpisodeId() {
  return crypto.randomBytes(8).toString("hex");
}

function trimRing(events, nowMs = Date.now()) {
  const list = Array.isArray(events) ? events.slice() : [];
  const cutoff = nowMs - RING_TTL_MS;
  const filtered = list.filter((e) => {
    if (!e || typeof e !== "object") return false;
    const t = Date.parse(e.started_at || e.ended_at || "");
    if (!Number.isFinite(t)) return true;
    return t >= cutoff;
  });
  if (filtered.length > RING_MAX) return filtered.slice(filtered.length - RING_MAX);
  return filtered;
}

function alertCounts(events, nowMs = Date.now()) {
  const list = Array.isArray(events) ? events : [];
  let open = 0;
  let last_24h = 0;
  const cutoff = nowMs - ALERT_24H_MS;
  for (const e of list) {
    if (!e || typeof e !== "object") continue;
    if (e.ended_at == null) open += 1;
    const t = Date.parse(e.started_at || "");
    if (Number.isFinite(t) && t >= cutoff) last_24h += 1;
  }
  return { open, last_24h };
}

/**
 * Update lifetime peaks only when strictly greater; attach at + top_services.
 */
function enrichMetricsPeaks(rec, hostStatus, snapshotCtx) {
  const sys = hostStatus && hostStatus.system && typeof hostStatus.system === "object" ? hostStatus.system : null;
  if (!sys) return;
  const nowIso = snapshotCtx.nowIso || new Date().toISOString();
  const peaks =
    rec.metrics_peaks && typeof rec.metrics_peaks === "object"
      ? rec.metrics_peaks
      : { cpu_percent: null, memory_percent: null };

  if (sys.cpu_percent != null && Number.isFinite(sys.cpu_percent)) {
    const cpu = Math.round(sys.cpu_percent);
    if (peaks.cpu_percent == null || cpu > peaks.cpu_percent) {
      peaks.cpu_percent = cpu;
      peaks.cpu_at = nowIso;
      peaks.cpu_top = snapshotCtx.cpuTop || [];
    }
  }

  const memPct = memoryPercentFromSystem(sys);
  if (memPct != null) {
    if (peaks.memory_percent == null || memPct > peaks.memory_percent) {
      peaks.memory_percent = memPct;
      peaks.memory_at = nowIso;
      peaks.memory_top = snapshotCtx.memTop || [];
    }
  }

  rec.metrics_peaks = peaks;
}

function ensureEpisodeState(rec) {
  if (!rec.metric_episode_state || typeof rec.metric_episode_state !== "object") {
    rec.metric_episode_state = {
      cpu: { above: 0, below: 0, openId: null },
      memory: { above: 0, below: 0, openId: null },
    };
  }
  for (const kind of ["cpu", "memory"]) {
    if (!rec.metric_episode_state[kind] || typeof rec.metric_episode_state[kind] !== "object") {
      rec.metric_episode_state[kind] = { above: 0, below: 0, openId: null };
    }
  }
  if (!Array.isArray(rec.metric_events)) rec.metric_events = [];
}

function findEvent(events, id) {
  return events.find((e) => e && e.id === id) || null;
}

function processKindEpisode({
  kind,
  value,
  threshold,
  state,
  events,
  nowIso,
  topServices,
  serviceCounts,
}) {
  if (value == null || !Number.isFinite(value)) {
    // Missing sample: do not advance open/close counters.
    return;
  }

  const aboveThreshold = value >= threshold;
  if (aboveThreshold) {
    state.above += 1;
    state.below = 0;
  } else {
    state.below += 1;
    state.above = 0;
  }

  if (!state.openId && state.above >= CONSECUTIVE_OPEN) {
    const id = newEpisodeId();
    state.openId = id;
    events.push({
      id,
      kind,
      max_value: Math.round(value),
      started_at: nowIso,
      ended_at: null,
      top_services: topServices,
      service_counts: serviceCounts,
    });
    return;
  }

  if (state.openId) {
    const ep = findEvent(events, state.openId);
    if (ep) {
      if (value > ep.max_value) {
        ep.max_value = Math.round(value);
        ep.top_services = topServices;
        ep.service_counts = serviceCounts;
      }
      if (state.below >= CONSECUTIVE_CLOSE) {
        ep.ended_at = nowIso;
        state.openId = null;
        state.below = 0;
        state.above = 0;
      }
    } else {
      state.openId = null;
    }
  }
}

/**
 * Main entry: enrich peaks + detect cpu/memory episodes on a host record.
 * Call after service_instances have been upserted for this heartbeat.
 */
function processHostMetrics(rec, opts = {}) {
  const hostStatus = rec.host_status || {};
  const sys = hostStatus.system && typeof hostStatus.system === "object" ? hostStatus.system : null;
  if (!sys) return;

  const nowMs = opts.nowMs != null ? opts.nowMs : Date.now();
  const nowIso = opts.nowIso || new Date(nowMs).toISOString();
  const effectiveStatusFn =
    typeof opts.effectiveStatusFn === "function"
      ? opts.effectiveStatusFn
      : (s) => ({ status: String(s.status || "unknown") });

  const cpuTop = topServicesSnapshot(rec.service_instances, "cpu", opts.deadTimeoutMs, nowMs, effectiveStatusFn);
  const memTop = topServicesSnapshot(rec.service_instances, "memory", opts.deadTimeoutMs, nowMs, effectiveStatusFn);
  const counts = serviceCountsFromInstances(rec.service_instances, effectiveStatusFn);

  enrichMetricsPeaks(rec, hostStatus, { nowIso, cpuTop, memTop });

  ensureEpisodeState(rec);
  const events = rec.metric_events;

  const cpuVal = sys.cpu_percent != null && Number.isFinite(sys.cpu_percent) ? Math.round(sys.cpu_percent) : null;
  const memVal = memoryPercentFromSystem(sys);
  const cpuThreshold = clampPercentThreshold(opts.cpuThreshold, CPU_OPEN_THRESHOLD);
  const memThreshold = clampPercentThreshold(opts.memThreshold, MEM_OPEN_THRESHOLD);

  processKindEpisode({
    kind: "cpu",
    value: cpuVal,
    threshold: cpuThreshold,
    state: rec.metric_episode_state.cpu,
    events,
    nowIso,
    topServices: cpuTop,
    serviceCounts: counts,
  });

  processKindEpisode({
    kind: "memory",
    value: memVal,
    threshold: memThreshold,
    state: rec.metric_episode_state.memory,
    events,
    nowIso,
    topServices: memTop,
    serviceCounts: counts,
  });

  rec.metric_events = trimRing(events, nowMs);
}

function listAlertsFromAgents(agentsIterable, query = {}, opts = {}) {
  const nowMs = opts.nowMs != null ? opts.nowMs : Date.now();
  const sinceMs =
    query.since != null
      ? Date.parse(String(query.since))
      : nowMs - RING_TTL_MS;
  const kindFilter = query.kind ? String(query.kind) : null;
  const agentFilter = query.agent_id ? String(query.agent_id) : null;
  const envFilter = query.environment ? String(query.environment).toLowerCase() : null;
  const productFilter = query.product ? String(query.product).toLowerCase() : null;

  const out = [];
  for (const rec of agentsIterable) {
    if (!rec) continue;
    if (agentFilter && rec.agent_id !== agentFilter) continue;
    const hostTags = opts.hostTagsFn ? opts.hostTagsFn(rec) : rec.tags || {};
    const environments = opts.environmentsFn ? opts.environmentsFn(rec) : [];
    const products = opts.productsFn ? opts.productsFn(rec) : [];

    if (envFilter) {
      const envs = (environments.length ? environments : [hostTags.environment || "unassigned"]).map((e) =>
        String(e).toLowerCase(),
      );
      if (!envs.includes(envFilter) && !(envFilter === "unassigned" && envs.includes("unassigned"))) continue;
    }
    if (productFilter) {
      const prods = (products.length ? products : ["unassigned"]).map((p) => String(p).toLowerCase());
      if (!prods.some((p) => p === productFilter)) continue;
    }

    const displayHostname = opts.displayHostnameFn ? opts.displayHostnameFn(rec) : null;
    for (const e of Array.isArray(rec.metric_events) ? rec.metric_events : []) {
      if (!e || typeof e !== "object") continue;
      if (kindFilter && e.kind !== kindFilter) continue;
      const t = Date.parse(e.started_at || "");
      if (Number.isFinite(sinceMs) && Number.isFinite(t) && t < sinceMs) continue;
      out.push({
        ...e,
        agent_id: rec.agent_id,
        display_hostname: displayHostname,
        environments: environments.length ? environments : hostEnvironmentsFallback(hostTags),
        products: products.length ? products : hostProductsFallback(hostTags),
        tags: hostTags,
      });
    }
  }

  out.sort((a, b) => {
    const ta = Date.parse(a.started_at || "") || 0;
    const tb = Date.parse(b.started_at || "") || 0;
    return tb - ta;
  });
  return out;
}

function hostEnvironmentsFallback(hostTags) {
  const ht = hostTags && typeof hostTags === "object" ? hostTags : {};
  if (ht.environment != null && String(ht.environment).trim()) return [String(ht.environment)];
  return ["unassigned"];
}

function hostProductsFallback(hostTags) {
  const ht = hostTags && typeof hostTags === "object" ? hostTags : {};
  if (ht.product != null && String(ht.product).trim()) return [String(ht.product)];
  return ["unassigned"];
}

module.exports = {
  CPU_OPEN_THRESHOLD,
  MEM_OPEN_THRESHOLD,
  CONSECUTIVE_OPEN,
  CONSECUTIVE_CLOSE,
  RING_MAX,
  RING_TTL_MS,
  memoryPercentFromSystem,
  topServicesSnapshot,
  alertCounts,
  trimRing,
  enrichMetricsPeaks,
  processHostMetrics,
  listAlertsFromAgents,
};
