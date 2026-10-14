const crypto = require("crypto");
const { pickServiceVersion } = require("./serviceVersion");

function normalizeInstanceKey(key) {
  return String(key || "").trim();
}

function computeInstanceId(serviceType, instanceKey) {
  const normalizedKey = normalizeInstanceKey(instanceKey);
  const h = crypto.createHash("sha256");
  h.update(String(serviceType || ""));
  h.update("\0");
  h.update(normalizedKey.toLowerCase());
  return `${serviceType}:${h.digest("hex").slice(0, 12)}`;
}

class InMemoryInventoryStore {
  constructor(opts) {
    this.leaseSecondsDefault = opts && opts.leaseSecondsDefault ? opts.leaseSecondsDefault : 120;
    this.nextHeartbeatSecondsDefault = opts && opts.nextHeartbeatSecondsDefault ? opts.nextHeartbeatSecondsDefault : 30;
    this.records = new Map();
  }

  _key(serviceType, instanceKey) {
    return `${serviceType}::${normalizeInstanceKey(instanceKey).toLowerCase()}`;
  }

  _isExpired(rec, nowMs) {
    return typeof rec.expiresAtMs === "number" && rec.expiresAtMs <= nowMs;
  }

  cleanupExpired(nowMs = Date.now()) {
    for (const [k, rec] of this.records.entries()) {
      if (this._isExpired(rec, nowMs)) this.records.delete(k);
    }
  }

  register(payload, nowMs = Date.now()) {
    const serviceType = payload.service_type;
    const instanceKey = payload.instance_key;
    if (!serviceType || !instanceKey) throw new Error("invalid_request");

    const key = this._key(serviceType, instanceKey);
    const instanceId = computeInstanceId(serviceType, instanceKey);

    const leaseSeconds = this.leaseSecondsDefault;
    const nextHeartbeatSeconds = this.nextHeartbeatSecondsDefault;

    const existing = this.records.get(key);
    const rec = {
      serviceType,
      instanceKey,
      instanceId,
      // keep original payload fields (metadata)
      meta: payload,
      pid: payload.pid,
      version: pickServiceVersion(payload.version, existing && existing.version),
      leaseSeconds,
      nextHeartbeatSeconds,
      updatedAtMs: nowMs,
      expiresAtMs: nowMs + leaseSeconds * 1000,
    };

    this.records.set(key, rec);
    return { instance_id: instanceId, lease_seconds: leaseSeconds, next_heartbeat_in_seconds: nextHeartbeatSeconds, server_time: new Date(nowMs).toISOString() };
  }

  heartbeat(payload, nowMs = Date.now()) {
    const serviceType = payload.service_type;
    const instanceKey = payload.instance_key;
    if (!serviceType || !instanceKey) throw new Error("invalid_request");

    const key = this._key(serviceType, instanceKey);
    const rec = this.records.get(key);
    if (!rec || this._isExpired(rec, nowMs)) return { unknown: true };

    // Update limited fields; keep meta snapshot mostly last payload.
    const next = { ...rec.meta, ...payload };
    if (payload.meta && typeof payload.meta === "object" && rec.meta?.meta && typeof rec.meta.meta === "object") {
      next.meta = { ...rec.meta.meta, ...payload.meta };
    }
    rec.meta = next;
    rec.pid = payload.pid || rec.pid;
    rec.version = pickServiceVersion(payload.version, rec.version);
    rec.updatedAtMs = nowMs;
    rec.expiresAtMs = nowMs + rec.leaseSeconds * 1000;

    return {
      instance_id: rec.instanceId,
      lease_seconds: rec.leaseSeconds,
      next_heartbeat_in_seconds: rec.nextHeartbeatSeconds,
    };
  }

  unregister(payload, nowMs = Date.now()) {
    const serviceType = payload.service_type;
    const instanceKey = payload.instance_key;
    if (!serviceType || !instanceKey) return { ok: true };

    const key = this._key(serviceType, instanceKey);
    this.records.delete(key);
    return { ok: true, server_time: new Date(nowMs).toISOString() };
  }

  getInventorySnapshot(nowMs = Date.now()) {
    this.cleanupExpired(nowMs);
    return Array.from(this.records.values()).map((r) => ({
      instance_id: r.instanceId,
      service_type: r.serviceType,
      instance_key: r.instanceKey,
      version: r.version,
      pid: r.pid,
      last_seen_at: new Date(r.updatedAtMs).toISOString(),
      expires_at: new Date(r.expiresAtMs).toISOString(),
      meta: r.meta,
    }));
  }
}

module.exports = { InMemoryInventoryStore };

