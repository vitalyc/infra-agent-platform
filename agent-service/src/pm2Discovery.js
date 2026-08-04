const { execPm2Jlist } = require("./pm2Client");
const { pm2LogTargets } = require("./inventoryMerge");
const {
  buildDiscovery,
  alignDiscoveryTags,
  resolveRecordSource,
  correlationPriority,
  inventoryKey,
} = require("./discoveryMeta");

function normalizePath(p) {
  return String(p || "")
    .trim()
    .replace(/\\/g, "/")
    .toLowerCase()
    .replace(/\/+$/, "");
}

function parseExcludeList(value) {
  const raw = String(value || "").trim();
  if (!raw) return new Set(["infra-agent-service"]);
  const names = raw
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  if (!names.includes("infra-agent-service")) names.push("infra-agent-service");
  return new Set(names);
}

function resolveInstanceKey(proc) {
  const cwd = String(proc.cwd || "").trim();
  const instances = Number(proc.instances) || 1;
  const execMode = String(proc.exec_mode || "").toLowerCase();
  if (instances > 1 || execMode === "cluster_mode" || execMode === "cluster") {
    const inst = proc.node_app_instance != null ? Number(proc.node_app_instance) : proc.pm_id;
    return `${cwd}:inst${inst}`;
  }
  return cwd;
}

function resolvePm2NameFromRecord(rec) {
  const tags = rec.meta && rec.meta.tags && typeof rec.meta.tags === "object" ? rec.meta.tags : {};
  const candidates = [tags.pm2_name, tags.pm2Name, rec.service_type];
  for (const value of candidates) {
    const name = String(value ?? "").trim();
    if (name) return name.toLowerCase();
  }
  return "";
}

function findCorrelatedRecord(snapshot, proc) {
  const pm2Name = String(proc.name || "").trim().toLowerCase();
  const cwdNorm = normalizePath(proc.cwd);
  const pid = proc.pid;

  // Same PID: adopt app_register / existing pm2 rows. Do not adopt process_scan
  // by PID — that would rename the service to the scan rule (e.g. jobber-tmp).
  const pidHits = [];
  for (const rec of snapshot) {
    if (pid != null && rec.pid === pid && resolveRecordSource(rec) !== "process_scan") {
      pidHits.push(rec);
    }
  }
  if (pidHits.length > 0) {
    pidHits.sort((a, b) => correlationPriority(a) - correlationPriority(b));
    return pidHits[0];
  }

  for (const rec of snapshot) {
    const recCwd = normalizePath(rec.meta && rec.meta.install_root ? rec.meta.install_root : rec.instance_key);
    const recPm2 = resolvePm2NameFromRecord(rec);
    if (recPm2 && recPm2 === pm2Name && recCwd === cwdNorm) return rec;
    if (String(rec.service_type || "").toLowerCase() === pm2Name && recCwd === cwdNorm) return rec;
  }
  return null;
}

/**
 * Decide inventory identity for a PM2 process.
 * Adopts app_register rows and same-named / cwd-keyed rows. Refuses mismatched
 * service_type that only matched by PID (e.g. scan rule "jobber-tmp" with exe path key).
 */
function resolvePm2InventoryIdentity(correlated, proc) {
  const pm2Name = String(proc.name || "").trim();
  const native = {
    service_type: pm2Name,
    instance_key: resolveInstanceKey(proc),
    correlated: false,
  };
  if (!correlated || !pm2Name) return native;

  if (resolveRecordSource(correlated) === "app_register") {
    return {
      service_type: correlated.service_type,
      instance_key: correlated.instance_key,
      correlated: true,
    };
  }

  const want = pm2Name.toLowerCase();
  if (String(correlated.service_type || "").toLowerCase() === want) {
    return {
      service_type: correlated.service_type,
      instance_key: correlated.instance_key,
      correlated: true,
    };
  }

  const recPm2 = resolvePm2NameFromRecord(correlated);
  const cwdNorm = normalizePath(proc.cwd);
  const recCwd = normalizePath(
    correlated.meta && correlated.meta.install_root ? correlated.meta.install_root : correlated.instance_key,
  );
  // Name+cwd hit only counts when instance_key is the app cwd (not a scan exe path).
  if (recPm2 === want && recCwd === cwdNorm && normalizePath(correlated.instance_key) === cwdNorm) {
    return {
      service_type: correlated.service_type,
      instance_key: correlated.instance_key,
      correlated: true,
    };
  }

  return native;
}

/** Drop other inventory rows for the same OS PID (scan/pm2 duplicates only). */
function dropSamePidOrphans(store, snapshot, kept, pid) {
  if (!store || !pid || !kept) return;
  const keptKey = inventoryKey(kept.service_type, kept.instance_key);
  for (const rec of snapshot) {
    if (rec.pid !== pid) continue;
    if (inventoryKey(rec.service_type, rec.instance_key) === keptKey) continue;
    const source = resolveRecordSource(rec);
    if (source !== "process_scan" && source !== "pm2") continue;
    store.unregister({
      service_type: rec.service_type,
      instance_key: rec.instance_key,
    });
  }
}

function buildPm2Counters(proc) {
  const counters = {
    pm2_pm_id: proc.pm_id,
    pm2_status: proc.status || null,
    pm2_restarts: proc.restart_time != null ? Number(proc.restart_time) : null,
    pm2_unstable_restarts: proc.unstable_restarts != null ? Number(proc.unstable_restarts) : null,
  };
  if (proc.monit) {
    if (proc.monit.cpu != null) counters.pm2_cpu = Number(proc.monit.cpu);
    if (proc.monit.memory != null) counters.pm2_memory = Number(proc.monit.memory);
  }
  if (proc.pm_uptime != null) counters.pm2_uptime_ms = Number(proc.pm_uptime);
  return counters;
}

class Pm2DiscoveryMonitor {
  constructor(opts) {
    this.store = opts.store;
    this.agentId = opts.agentId;
    this.pollMs = opts.pollMs || 10_000;
    this.enabled = Boolean(opts.enabled);
    this.debug = Boolean(opts.debug);
    this.excludeNames = parseExcludeList(opts.excludeNames);
    this.timer = null;
    this.previousManaged = new Map();
    this.lastError = null;
    this.lastProcessCount = 0;
  }

  start() {
    if (!this.enabled) return;
    // eslint-disable-next-line no-console
    console.log(`[pm2-discovery] enabled poll_ms=${this.pollMs} exclude=${[...this.excludeNames].join(",")}`);
    this.timer = setInterval(() => {
      this.tick().catch((err) => {
        // eslint-disable-next-line no-console
        console.error("[pm2-discovery] tick failed:", err && err.message ? err.message : err);
      });
    }, this.pollMs);
    this.tick().catch((err) => {
      // eslint-disable-next-line no-console
      console.error("[pm2-discovery] initial tick failed:", err && err.message ? err.message : err);
    });
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick() {
    if (!this.enabled) return;
    const result = await execPm2Jlist();
    if (!result.ok) {
      this.lastError = result.error || "pm2_jlist_failed";
      if (this.debug) {
        // eslint-disable-next-line no-console
        console.log(`[pm2-discovery][debug] jlist failed: ${this.lastError}`);
      }
      return;
    }
    this.lastError = null;
    this.lastProcessCount = result.processes.length;

    const snapshot = this.store.getInventorySnapshot(Date.now());
    const nowIso = new Date().toISOString();
    const currentlyManaged = new Map();

    for (const proc of result.processes) {
      const pm2Name = String(proc.name || "").trim();
      if (!pm2Name) continue;
      if (this.excludeNames.has(pm2Name.toLowerCase())) continue;
      if (String(proc.status || "").toLowerCase() === "stopped") continue;

      const correlated = findCorrelatedRecord(snapshot, proc);
      const identity = resolvePm2InventoryIdentity(correlated, proc);
      const instanceKey = identity.instance_key;
      const serviceType = identity.service_type;
      const mapKey = inventoryKey(serviceType, instanceKey);
      currentlyManaged.set(mapKey, { service_type: serviceType, instance_key: instanceKey });

      const prevMeta = identity.correlated && correlated && correlated.meta ? correlated.meta : {};
      const prevTags = prevMeta.tags && typeof prevMeta.tags === "object" ? prevMeta.tags : {};
      const integration = identity.correlated ? "agent_integrated" : "pm2_only";
      const logTargetsFromPm2 = pm2LogTargets(proc);

      const discovery = buildDiscovery({
        tags: { discovery_mode: "pm2", pm2_name: pm2Name },
        installRoot: proc.cwd,
        instanceKey,
        agentId: this.agentId,
        cwd: proc.cwd,
        pm2Name,
        pmId: proc.pm_id,
        observedAt: nowIso,
        raw: {
          source: "pm2",
          method: "pm2_jlist",
          by: "agent-service",
        },
      });
      const tags = alignDiscoveryTags(
        {
          ...prevTags,
          pm2_name: pm2Name,
          discovery_mode: "pm2",
          integration,
        },
        discovery,
      );

      const payload = {
        service_type: serviceType,
        instance_key: instanceKey,
        pid: proc.pid,
        version: prevMeta.version || proc.version || null,
        tags,
        group: prevMeta.group,
        links: prevMeta.links,
        install_root: proc.cwd,
        config_roots: Array.isArray(prevMeta.config_roots) ? prevMeta.config_roots : [],
        config_files: Array.isArray(prevMeta.config_files) ? prevMeta.config_files : [],
        log_targets: Array.isArray(prevMeta.log_targets) && prevMeta.log_targets.length > 0
          ? prevMeta.log_targets
          : logTargetsFromPm2,
        safe_config: prevMeta.safe_config,
        meta: prevMeta.meta,
        health: {
          status: String(proc.status || "").toLowerCase() === "online" ? "ok" : "warn",
          reason: `pm2 status=${proc.status || "unknown"}`,
          observed_at: nowIso,
        },
        counters: {
          ...(prevMeta.counters && typeof prevMeta.counters === "object" ? prevMeta.counters : {}),
          ...buildPm2Counters(proc),
        },
        discovery,
        _pm2_log_targets: logTargetsFromPm2,
      };

      this.store.register(payload);
      dropSamePidOrphans(
        this.store,
        snapshot,
        { service_type: serviceType, instance_key: instanceKey },
        proc.pid,
      );
    }

    for (const [oldKey, oldInstance] of this.previousManaged.entries()) {
      if (!currentlyManaged.has(oldKey)) {
        const rec = snapshot.find(
          (r) =>
            `${r.service_type}::${String(r.instance_key).toLowerCase()}` === oldKey &&
            r.meta &&
            r.meta.tags &&
            r.meta.tags.integration === "pm2_only",
        );
        if (rec) {
          this.store.unregister({
            service_type: oldInstance.service_type,
            instance_key: oldInstance.instance_key,
          });
        }
      }
    }
    this.previousManaged = currentlyManaged;

    if (this.debug) {
      // eslint-disable-next-line no-console
      console.log(
        `[pm2-discovery][debug] processes=${result.processes.length} managed=${currentlyManaged.size}`,
      );
    }
  }
}

module.exports = {
  Pm2DiscoveryMonitor,
  findCorrelatedRecord,
  resolvePm2InventoryIdentity,
  dropSamePidOrphans,
  resolveInstanceKey,
  parseExcludeList,
};
