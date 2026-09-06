/**
 * Relative-key safety for the S3 file browser.
 * API keys are relative to the configured bucket prefix.
 */

function normalizePrefix(prefix) {
  return String(prefix || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

function joinKey(...parts) {
  return parts
    .map((p) => String(p || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .join("/");
}

function parseAdminRoles(raw) {
  const parts = String(raw || "")
    .split(/[,;\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return parts.length ? parts : ["admin", "infra-admin"];
}

function isAdminFromRoles(roles, adminRoles) {
  const wanted = new Set(parseAdminRoles(Array.isArray(adminRoles) ? adminRoles.join(",") : adminRoles));
  const have = Array.isArray(roles) ? roles : [];
  return have.some((r) => wanted.has(String(r || "").trim().toLowerCase()));
}

function capabilitiesFor(isAdmin) {
  return {
    list: true,
    download: true,
    upload: Boolean(isAdmin),
    delete: Boolean(isAdmin),
  };
}

/**
 * Reject traversal, absolute paths, and control chars.
 * Empty string is allowed (bucket/prefix root).
 * Trailing slash marks a folder prefix.
 */
function isSafeRelativeKey(key, { allowTrailingSlash = true } = {}) {
  const raw = String(key == null ? "" : key).replace(/\\/g, "/");
  if (raw.length > 1024) return false;
  if (/[\0\r\n]/.test(raw)) return false;
  if (raw.startsWith("/")) return false;
  if (raw.includes("//")) return false;
  const trimmed = allowTrailingSlash ? raw.replace(/\/+$/, "") : raw;
  if (trimmed === "" && (raw === "" || (allowTrailingSlash && raw.endsWith("/")))) return true;
  const parts = trimmed.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return false;
  return parts.every((p) => p.length > 0 && p.length <= 255);
}

function stripTrailingSlash(key) {
  return String(key || "").replace(/\/+$/, "");
}

function ensureTrailingSlash(prefix) {
  const p = String(prefix || "");
  if (!p) return "";
  return p.endsWith("/") ? p : `${p}/`;
}

function toS3Key(rootPrefix, relativeKey) {
  const root = normalizePrefix(rootPrefix);
  const rel = String(relativeKey || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!isSafeRelativeKey(rel)) throw new Error("invalid_key");
  return joinKey(root, rel);
}

function toS3Prefix(rootPrefix, relativePrefix) {
  const key = toS3Key(rootPrefix, stripTrailingSlash(relativePrefix));
  const root = normalizePrefix(rootPrefix);
  if (!key) return root ? `${root}/` : "";
  return `${key}/`;
}

function toRelativeKey(rootPrefix, s3Key) {
  const root = normalizePrefix(rootPrefix);
  const full = String(s3Key || "").replace(/\\/g, "/");
  if (!root) return full.replace(/^\/+/, "");
  const rooted = `${root}/`;
  if (full === root) return "";
  if (!full.startsWith(rooted)) return null;
  return full.slice(rooted.length);
}

function parentPrefix(relativePrefix) {
  const trimmed = stripTrailingSlash(relativePrefix);
  if (!trimmed) return "";
  const idx = trimmed.lastIndexOf("/");
  if (idx < 0) return "";
  return `${trimmed.slice(0, idx)}/`;
}

function basename(relativeKey) {
  const trimmed = stripTrailingSlash(relativeKey);
  if (!trimmed) return "";
  const idx = trimmed.lastIndexOf("/");
  return idx < 0 ? trimmed : trimmed.slice(idx + 1);
}

function assertKeyInRoot(rootPrefix, s3Key) {
  const rel = toRelativeKey(rootPrefix, s3Key);
  if (rel == null || !isSafeRelativeKey(rel)) throw new Error("invalid_key");
  return rel;
}

module.exports = {
  normalizePrefix,
  joinKey,
  parseAdminRoles,
  isAdminFromRoles,
  capabilitiesFor,
  isSafeRelativeKey,
  stripTrailingSlash,
  ensureTrailingSlash,
  toS3Key,
  toS3Prefix,
  toRelativeKey,
  parentPrefix,
  basename,
  assertKeyInRoot,
};
