const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { buildDiscovery, alignDiscoveryTags, resolveRecordSource, inventoryKey } = require("./discoveryMeta");

const execFileAsync = promisify(execFile);

function normalizeLogTargets(logTargets) {
  if (!Array.isArray(logTargets)) return [];
  const out = [];
  for (const target of logTargets) {
    if (!target) continue;
    if (typeof target === "string") {
      const value = String(target).trim();
      if (value) out.push({ kind: "file_glob", value });
      continue;
    }
    if (typeof target === "object") {
      const kind = String(target.kind || "").trim();
      const value = String(target.value || "").trim();
      if (kind === "file_glob" && value) out.push({ kind: "file_glob", value });
    }
  }
  return out;
}

function normalizeRule(rule, idx) {
  if (!rule || typeof rule !== "object") return null;
  const serviceType = String(rule.service_type || "").trim();
  if (!serviceType) return null;
  return {
    rule_id: String(rule.rule_id || `${serviceType}:${idx + 1}`),
    service_type: serviceType,
    match: {
      process_name: String((rule.match && rule.match.process_name) || "").trim().toLowerCase(),
      executable_path_contains: String((rule.match && rule.match.executable_path_contains) || "").trim().toLowerCase(),
    },
    tags: rule.tags && typeof rule.tags === "object" ? { ...rule.tags } : {},
    config_roots: Array.isArray(rule.config_roots) ? rule.config_roots : [],
    config_files: Array.isArray(rule.config_files) ? rule.config_files : [],
    log_targets: normalizeLogTargets(rule.log_targets),
    links: Array.isArray(rule.links) ? rule.links : [],
    min_instances: Number.isFinite(rule.min_instances) ? Number(rule.min_instances) : 1,
    max_instances: Number.isFinite(rule.max_instances) ? Number(rule.max_instances) : 1,
  };
}

function parseConfigFile(configPath) {
  const raw = fs.readFileSync(configPath, "utf8");
  const parsed = JSON.parse(raw);
  const rules = Array.isArray(parsed && parsed.rules) ? parsed.rules : [];
  return {
    version: String((parsed && parsed.version) || "1"),
    rules: rules.map(normalizeRule).filter(Boolean),
  };
}

function toInstanceKey(proc, strategy = "exe_path") {
  if (strategy === "pid") return `pid:${proc.pid}`;
  if (strategy === "name_pid") return `${proc.name || "unknown"}:${proc.pid}`;
  if (proc.executablePath) return proc.executablePath;
  return `${proc.name || "unknown"}:${proc.pid}`;
}

function normalizeProcessRow(row) {
  return {
    pid: Number(row.ProcessId || row.processId || row.pid || 0),
    name: String(row.Name || row.name || "").trim(),
    executablePath: String(row.ExecutablePath || row.executablePath || "").trim(),
    commandLine: String(row.CommandLine || row.commandLine || "").trim(),
  };
}

async function listProcessesWindows() {
  const script =
    "Get-CimInstance Win32_Process | Select-Object ProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress";
  const { stdout } = await execFileAsync("powershell", ["-NoProfile", "-Command", script], {
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024,
  });
  const trimmed = String(stdout || "").trim();
  if (!trimmed) return [];
  const parsed = JSON.parse(trimmed);
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  return rows.map(normalizeProcessRow).filter((x) => x.pid > 0);
}

/** True when this OS process is the agent itself (must never become a scan inventory row). */
function isAgentSelfProcess(proc, agentPid = process.pid) {
  if (!proc) return false;
  if (Number(proc.pid) === Number(agentPid)) return true;
  const cmd = String(proc.commandLine || "").toLowerCase();
  if (!cmd) return false;
  if (cmd.includes("infra-agent-service")) return true;
  // Windows install layout / release paths for this agent.
  if (cmd.includes("\\infra-agent\\") || cmd.includes("/infra-agent/")) return true;
  return false;
}

function normalizeDebugLevel(value) {
  const v = String(value || "").trim().toLowerCase();
  if (!v || v === "off" || v === "false" || v === "0" || v === "none") return "off";
  if (v === "verbose") return "verbose";
  if (v === "basic" || v === "true" || v === "1") return "basic";
  return "basic";
}

/** Exact match, or simple `*` glob (e.g. `augment*.exe`). Pattern is already lowercased. */
function processNameMatches(procName, pattern) {
  if (!pattern) return true;
  if (!pattern.includes("*")) return procName === pattern;
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i").test(procName);
}

function evaluateRule(proc, rule) {
  const reasons = [];
  const procName = String(proc.name || "").toLowerCase();
  const exe = String(proc.executablePath || "").toLowerCase();
  if (rule.match.process_name && !processNameMatches(procName, rule.match.process_name)) {
    reasons.push(`process_name_mismatch expected="${rule.match.process_name}" actual="${procName}"`);
  }
  if (rule.match.executable_path_contains && !exe.includes(rule.match.executable_path_contains)) {
    reasons.push(`executable_path_contains_mismatch expected_contains="${rule.match.executable_path_contains}" actual="${exe}"`);
  }
  return { ok: reasons.length === 0, reasons };
}

class ProcessDiscoveryMonitor {
  constructor(opts) {
    this.store = opts.store;
    this.pollMs = opts.pollMs;
    this.configPath = opts.configPath;
    this.agentId = opts.agentId;
    this.enabled = Boolean(opts.enabled && this.configPath);
    this.debugLevel = normalizeDebugLevel(opts.debug);
    this.debug = this.debugLevel !== "off";
    this.timer = null;
    this.rules = [];
    this.previousManaged = new Map();
  }

  start() {
    if (!this.enabled) return;
    if (this.debug) {
      // eslint-disable-next-line no-console
      console.log(`[process-discovery][debug] enabled: level=${this.debugLevel} poll_ms=${this.pollMs}, config=${this.configPath}`);
    }
    this.loadConfig();
    this.timer = setInterval(() => {
      this.tick().catch((err) => {
        // eslint-disable-next-line no-console
        console.error("[process-discovery] tick failed:", err && err.message ? err.message : err);
      });
    }, this.pollMs);
    this.tick().catch((err) => {
      // eslint-disable-next-line no-console
      console.error("[process-discovery] initial tick failed:", err && err.message ? err.message : err);
    });
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  loadConfig() {
    const parsed = parseConfigFile(this.configPath);
    this.rules = parsed.rules;
    // eslint-disable-next-line no-console
    console.log(`[process-discovery] loaded ${this.rules.length} rules from ${this.configPath}`);
    if (this.debug) {
      for (const r of this.rules) {
        // eslint-disable-next-line no-console
        console.log(
          `[process-discovery][debug] rule=${r.rule_id} service_type=${r.service_type} process_name=${r.match.process_name || "*"} executable_path_contains=${r.match.executable_path_contains || "*"}`,
        );
      }
    }
  }

  async tick() {
    if (!this.enabled) return;
    const procs = process.platform === "win32" ? await listProcessesWindows() : [];
    if (this.debug) {
      // eslint-disable-next-line no-console
      console.log(`[process-discovery][debug] tick: scanned_processes=${procs.length}`);
      if (this.debugLevel === "verbose") {
        for (const p of procs) {
          // eslint-disable-next-line no-console
          console.log(`[process-discovery][debug][verbose] pid=${p.pid} name="${p.name}" exe="${p.executablePath}"`);
        }
      }
    }
    const nowIso = new Date().toISOString();
    const currentlyManaged = new Map();
    const snapshot = this.store.getInventorySnapshot(Date.now());
    // PIDs already claimed by pm2 / app_register (or another scan key) must not
    // get a second inventory row from process discovery.
    const claimedPids = new Map();
    for (const rec of snapshot) {
      if (rec.pid == null || !(Number(rec.pid) > 0)) continue;
      const source = resolveRecordSource(rec);
      const entry = {
        key: inventoryKey(rec.service_type, rec.instance_key),
        source,
      };
      const prev = claimedPids.get(rec.pid);
      if (!prev || (prev.source === "process_scan" && source !== "process_scan")) {
        claimedPids.set(rec.pid, entry);
      }
    }

    for (const rule of this.rules) {
      const candidates = rule.match.process_name
        ? procs.filter((p) => processNameMatches(String(p.name || "").toLowerCase(), rule.match.process_name))
        : procs;
      const matches = [];
      const rejected = [];
      for (const p of candidates) {
        if (isAgentSelfProcess(p)) {
          if (this.debug) {
            // eslint-disable-next-line no-console
            console.log(
              `[process-discovery][debug] rule=${rule.rule_id} skip agent self pid=${p.pid} name="${p.name}"`,
            );
          }
          continue;
        }
        const verdict = evaluateRule(p, rule);
        if (verdict.ok) matches.push(p);
        else rejected.push({ proc: p, reasons: verdict.reasons });
      }
      if (this.debug) {
        // eslint-disable-next-line no-console
        console.log(
          `[process-discovery][debug] rule=${rule.rule_id} candidates=${candidates.length} matched=${matches.length} rejected=${rejected.length}`,
        );
        for (const item of rejected.slice(0, 20)) {
          // eslint-disable-next-line no-console
          console.log(
            `[process-discovery][debug] rule=${rule.rule_id} rejected pid=${item.proc.pid} name="${item.proc.name}" exe="${item.proc.executablePath}" reasons=${item.reasons.join("; ")}`,
          );
        }
      }

      const keptMatches = [];
      for (const proc of matches) {
        const instanceKey = toInstanceKey(proc, "exe_path");
        const key = inventoryKey(rule.service_type, instanceKey);
        const owner = claimedPids.get(proc.pid);
        // Never create/refresh a scan row when this PID is already owned by pm2 or
        // app_register — including when they rewrote *this* key (source flip).
        if (owner && owner.source !== "process_scan") {
          if (this.debug) {
            // eslint-disable-next-line no-console
            console.log(
              `[process-discovery][debug] skip pid=${proc.pid} rule=${rule.rule_id}: owned by ${owner.key} source=${owner.source}`,
            );
          }
          continue;
        }
        if (owner && owner.key !== key) {
          if (this.debug) {
            // eslint-disable-next-line no-console
            console.log(
              `[process-discovery][debug] skip pid=${proc.pid} rule=${rule.rule_id}: already owned by ${owner.key} source=${owner.source}`,
            );
          }
          continue;
        }
        keptMatches.push(proc);
        currentlyManaged.set(key, { service_type: rule.service_type, instance_key: instanceKey });
        claimedPids.set(proc.pid, { key, source: "process_scan" });
      }

      const count = keptMatches.length;
      for (let idx = 0; idx < keptMatches.length; idx += 1) {
        const proc = keptMatches[idx];
        const instanceKey = toInstanceKey(proc, "exe_path");

        const healthStatus = count < rule.min_instances || count > rule.max_instances ? "warn" : "ok";
        const healthReason =
          healthStatus === "ok"
            ? "instance count is within configured thresholds"
            : `instance count ${count} is outside [${rule.min_instances}, ${rule.max_instances}]`;

        const installRoot = proc.executablePath ? path.dirname(proc.executablePath) : null;
        const discovery = buildDiscovery({
          tags: {
            discovery_mode: "process_scan",
            discovered_process_name: proc.name || null,
          },
          installRoot,
          instanceKey,
          agentId: this.agentId,
          executable: proc.executablePath || null,
          discoveredProcessName: proc.name || null,
          observedAt: nowIso,
          raw: {
            source: "process_scan",
            method: "win32_process_scan",
            by: "agent-service",
          },
        });
        const tags = alignDiscoveryTags(
          {
            ...rule.tags,
            discovery_mode: "process_scan",
            discovered_process_name: proc.name || null,
          },
          discovery,
        );

        this.store.register({
          service_type: rule.service_type,
          instance_key: instanceKey,
          pid: proc.pid,
          version: null,
          tags,
          group: {
            rule_id: rule.rule_id,
            strategy: "process_scan_rule",
          },
          links: rule.links,
          install_root: installRoot,
          config_roots: rule.config_roots,
          config_files: rule.config_files,
          log_targets: rule.log_targets,
          started_at: null,
          health: {
            status: healthStatus,
            reason: healthReason,
            observed_at: nowIso,
          },
          counters: {
            instance_count_for_rule: count,
            instance_ordinal_for_rule: idx + 1,
          },
          discovery,
        });
      }
    }

    for (const [oldKey, oldInstance] of this.previousManaged.entries()) {
      if (!currentlyManaged.has(oldKey)) {
        // Only drop rows we still own as process_scan. If PM2 adopted this key,
        // leave it alone (unregister would delete the pm2-enriched row).
        const live = this.store.getInventorySnapshot(Date.now()).find(
          (r) => inventoryKey(r.service_type, r.instance_key) === oldKey,
        );
        if (live && resolveRecordSource(live) !== "process_scan") continue;
        this.store.unregister({
          service_type: oldInstance.service_type,
          instance_key: oldInstance.instance_key,
        });
      }
    }
    this.previousManaged = currentlyManaged;
  }
}

module.exports = {
  ProcessDiscoveryMonitor,
  isAgentSelfProcess,
  normalizeProcessRow,
  processNameMatches,
  evaluateRule,
};
