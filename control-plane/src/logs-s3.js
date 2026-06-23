const crypto = require("crypto");

/**
 * Shared S3 object key layout for log snapshots.
 *
 * This file is duplicated inside each deployable service so that
 * `control-plane` can run standalone (e.g. on EC2 without the repo root `lib/`).
 */
function sanitizeSegment(s) {
  const t = String(s || "")
    .replace(/[^a-zA-Z0-9._@-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
  return (t || "x").slice(0, 128);
}

function instanceKeyHash(instanceKey) {
  return crypto
    .createHash("sha256")
    .update(String(instanceKey || "").trim().toLowerCase())
    .digest("hex")
    .slice(0, 16);
}

function buildLogObjectKey(opts) {
  const prefix = String(opts.prefix || "").replace(/^\/+|\/+$/g, "");
  const parts = [
    prefix,
    sanitizeSegment(opts.agentId),
    sanitizeSegment(opts.serviceType),
    instanceKeyHash(opts.instanceKey),
    sanitizeSegment(opts.fileBasename),
  ].filter((p) => p && String(p).length);
  return parts.join("/");
}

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

module.exports = { buildLogObjectKey, buildServiceLogsPrefix, sanitizeSegment, instanceKeyHash };

