const crypto = require("crypto");

/**
 * Shared S3 object key layout for log snapshots (agent-service upload + control-plane reads).
 * Keep agent and control-plane in sync via this module.
 */
const MAX_REL_SEGMENTS = 8;

function sanitizeSegment(s) {
  const t = String(s || "")
    .replace(/[^a-zA-Z0-9._@-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  return (t || "x").slice(0, 128);
}

function instanceKeyHash(instanceKey) {
  return crypto.createHash("sha256").update(String(instanceKey || "").trim().toLowerCase()).digest("hex").slice(0, 16);
}

/**
 * Keep nested log paths (e.g. jobUUID/General-date.log) as S3 key suffixes.
 * Flat names stay a single segment (same as the old basename-only layout).
 */
function sanitizeRelPath(rel) {
  const raw = String(rel || "")
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");
  if (!raw) return "x";
  const segs = raw.split("/").filter(Boolean);
  if (segs.some((s) => s === ".." || s === ".")) {
    return sanitizeSegment(segs[segs.length - 1]);
  }
  return segs.slice(0, MAX_REL_SEGMENTS).map(sanitizeSegment).join("/");
}

/**
 * @param {{ prefix?: string, agentId: string, serviceType: string, instanceKey: string, fileBasename?: string, fileRelPath?: string }} opts
 */
function buildLogObjectKey(opts) {
  const prefix = String(opts.prefix || "").replace(/^\/+|\/+$/g, "");
  const filePart = sanitizeRelPath(opts.fileRelPath || opts.fileBasename);
  const parts = [
    prefix,
    sanitizeSegment(opts.agentId),
    sanitizeSegment(opts.serviceType),
    instanceKeyHash(opts.instanceKey),
    filePart,
  ].filter((p) => p && String(p).length);
  return parts.join("/");
}

/** S3 prefix (with trailing slash) for all log objects of one service instance. */
function buildServiceLogsPrefix(opts) {
  const prefix = String(opts.prefix || "").replace(/^\/+|\/+$/g, "");
  const parts = [
    prefix,
    sanitizeSegment(opts.agentId),
    sanitizeSegment(opts.serviceType),
    instanceKeyHash(opts.instanceKey),
  ].filter((p) => p && String(p).length);
  return parts.join("/") + "/";
}

module.exports = {
  buildLogObjectKey,
  buildServiceLogsPrefix,
  sanitizeSegment,
  sanitizeRelPath,
  instanceKeyHash,
};
