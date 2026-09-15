/**
 * Browser CORS for operator API callers (HTML sample, Injecto UI on another origin).
 * Unset / empty CONTROL_PLANE_CORS_ORIGINS → no CORS headers (server-side stat does not need them).
 *
 * Allowlist entries (comma-separated):
 * - full origin: `https://stat.example`
 * - hostname: `localhost` (any port; also 127.0.0.1)
 * - wildcard DNS: `*.virtualott.com` (apex + any subdomain)
 * - `*` reflects any Origin except file:// (`null`). List `null` explicitly to allow file://.
 */

function parseCorsOrigins(raw) {
  return String(raw || "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function originHostname(origin) {
  if (!origin || origin === "null") return null;
  try {
    return String(new URL(origin).hostname || "").toLowerCase();
  } catch {
    return null;
  }
}

function isLoopbackHost(host) {
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function hostMatchesRule(host, rule) {
  const pattern = String(rule || "").toLowerCase();
  if (!host || !pattern || pattern.includes("://") || pattern === "*" || pattern === "null") return false;
  if (pattern === "localhost") return isLoopbackHost(host);
  if (pattern.startsWith("*.")) {
    const apex = pattern.slice(2);
    if (!apex) return false;
    return host === apex || host.endsWith(`.${apex}`);
  }
  return host === pattern;
}

function ruleAllowsOrigin(origin, rule) {
  if (rule === origin) return true;
  if (rule === "*" && origin !== "null") return true;
  return hostMatchesRule(originHostname(origin), rule);
}

function resolveAllowOrigin(requestOrigin, allowedList) {
  const origin = String(requestOrigin || "").trim();
  const list = Array.isArray(allowedList) ? allowedList : [];
  if (!origin || !list.length) return null;
  for (const rule of list) {
    if (ruleAllowsOrigin(origin, rule)) return origin;
  }
  return null;
}

function applyCorsHeaders(req, res, allowedList) {
  const allow = resolveAllowOrigin(req && req.headers ? req.headers.origin : "", allowedList);
  if (!allow) return false;
  res.setHeader("Access-Control-Allow-Origin", allow);
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Max-Age", "600");
  return true;
}

module.exports = {
  parseCorsOrigins,
  resolveAllowOrigin,
  applyCorsHeaders,
};
