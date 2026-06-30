const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function resolveServiceConfigDir(configuredDir) {
  const configured = String(configuredDir || "").trim();
  if (configured) return configured;

  const cwd = process.cwd();
  if (path.basename(cwd) === "agent-service" && path.basename(path.dirname(cwd)) === "current") {
    return path.join(path.dirname(path.dirname(cwd)), "shared", "service-config");
  }
  if (path.basename(cwd) === "current") {
    return path.join(path.dirname(cwd), "shared", "service-config");
  }
  if (process.platform === "win32") return "C:\\infra-agent\\shared\\service-config";
  return "/opt/infra-agent/shared/service-config";
}

function serviceMapKey(serviceType, instanceKey) {
  return `${String(serviceType || "").trim()}::${String(instanceKey || "").trim().toLowerCase()}`;
}

function configFileName(serviceType, instanceKey) {
  const safeType = String(serviceType || "unknown")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .slice(0, 64);
  const h = crypto.createHash("sha256").update(String(instanceKey || "").toLowerCase()).digest("hex").slice(0, 12);
  return `${safeType}__${h}.json`;
}

function normalizeOverlay(raw) {
  if (!raw || typeof raw !== "object") return null;
  const serviceType = String(raw.service_type || "").trim();
  const instanceKey = String(raw.instance_key || "").trim();
  if (!serviceType || !instanceKey) return null;

  const logTargets = [];
  if (Array.isArray(raw.log_targets)) {
    for (const t of raw.log_targets) {
      if (!t) continue;
      if (typeof t === "string") {
        const value = t.trim();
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
  if (Array.isArray(raw.links)) {
    for (const lnk of raw.links) {
      if (!lnk || typeof lnk !== "object") continue;
      const label = String(lnk.label || "").trim();
      const url = String(lnk.url || "").trim();
      if (url) links.push({ label, url });
    }
  }

  return {
    version: 1,
    service_type: serviceType,
    instance_key: instanceKey,
    environment: raw.environment != null ? String(raw.environment).trim() : "",
    product: raw.product != null ? String(raw.product).trim() : "",
    client: raw.client != null ? String(raw.client).trim() : "",
    log_targets: logTargets,
    links,
    updated_at: raw.updated_at || null,
    updated_by: raw.updated_by || null,
  };
}

class ServiceConfigStore {
  constructor(opts) {
    this.dir = resolveServiceConfigDir(opts && opts.configDir);
    this.cache = new Map();
    this.lastError = null;
  }

  getDir() {
    return this.dir;
  }

  async ensureDir() {
    await fs.promises.mkdir(this.dir, { recursive: true });
  }

  async reload() {
    this.cache.clear();
    this.lastError = null;
    try {
      await this.ensureDir();
      const names = await fs.promises.readdir(this.dir);
      for (const name of names) {
        if (!name.endsWith(".json")) continue;
        const filePath = path.join(this.dir, name);
        try {
          const raw = await fs.promises.readFile(filePath, "utf8");
          const parsed = normalizeOverlay(JSON.parse(raw));
          if (!parsed) continue;
          this.cache.set(serviceMapKey(parsed.service_type, parsed.instance_key), parsed);
        } catch (e) {
          // eslint-disable-next-line no-console
          console.warn(`[service-config] skip ${name}:`, e && e.message ? e.message : e);
        }
      }
    } catch (e) {
      this.lastError = e && e.message ? e.message : String(e);
    }
    return this.cache.size;
  }

  get(serviceType, instanceKey) {
    return this.cache.get(serviceMapKey(serviceType, instanceKey)) || null;
  }

  async write(serviceType, instanceKey, patch, updatedBy) {
    const st = String(serviceType || "").trim();
    const ik = String(instanceKey || "").trim();
    if (!st || !ik) throw new Error("invalid_service_identity");

    await this.ensureDir();
    const nowIso = new Date().toISOString();
    const prev = this.get(st, ik) || {
      version: 1,
      service_type: st,
      instance_key: ik,
      environment: "",
      product: "",
      client: "",
      log_targets: [],
      links: [],
    };

    const next = normalizeOverlay({
      version: 1,
      service_type: st,
      instance_key: ik,
      environment: patch.environment !== undefined ? patch.environment : prev.environment,
      product: patch.product !== undefined ? patch.product : prev.product,
      client: patch.client !== undefined ? patch.client : prev.client,
      log_targets: patch.log_targets !== undefined ? patch.log_targets : prev.log_targets,
      links: patch.links !== undefined ? patch.links : prev.links,
      updated_at: nowIso,
      updated_by: updatedBy || patch.updated_by || "agent",
    });
    if (!next) throw new Error("invalid_overlay");

    const filePath = path.join(this.dir, configFileName(st, ik));
    await fs.promises.writeFile(filePath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    this.cache.set(serviceMapKey(st, ik), next);
    return next;
  }
}

module.exports = {
  ServiceConfigStore,
  resolveServiceConfigDir,
  serviceMapKey,
  configFileName,
  normalizeOverlay,
};
