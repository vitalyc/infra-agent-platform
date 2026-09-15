/** Canonical dotted IPv4, or null. Accepts `:ffff:`-mapped strings. */
function parseIpv4(value) {
  if (value == null) return null;
  let s = String(value).trim().toLowerCase();
  if (!s) return null;
  if (s.startsWith("::ffff:")) s = s.slice(7);
  const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const octets = m.slice(1).map((part) => Number(part));
  if (octets.some((n) => !Number.isInteger(n) || n > 255)) return null;
  if (octets.every((n) => n === 0)) return null;
  return octets.join(".");
}

function octets(ip) {
  const parsed = parseIpv4(ip);
  if (!parsed) return null;
  return parsed.split(".").map((part) => Number(part));
}

function isLoopbackOrReservedIpv4(ip) {
  const o = octets(ip);
  if (!o) return true;
  const a = o[0];
  const b = o[1];
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a >= 224) return true;
  return false;
}

function isRfc1918Ipv4(ip) {
  const o = octets(ip);
  if (!o) return false;
  const a = o[0];
  const b = o[1];
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function isCgnatIpv4(ip) {
  const o = octets(ip);
  if (!o) return false;
  return o[0] === 100 && o[1] >= 64 && o[1] <= 127;
}

function isPublicIpv4(ip) {
  if (!parseIpv4(ip)) return false;
  if (isLoopbackOrReservedIpv4(ip)) return false;
  if (isRfc1918Ipv4(ip)) return false;
  if (isCgnatIpv4(ip)) return false;
  return true;
}

function firstInterfaceIpv4(interfaces, predicate) {
  const list = Array.isArray(interfaces) ? interfaces : [];
  for (const row of list) {
    const ip = parseIpv4(row && row.address);
    if (ip && predicate(ip)) return ip;
  }
  return null;
}

/**
 * One internal (RFC1918) and one public IPv4 for a host.
 * Agent-reported fields win; then EC2 IMDS; then local NICs; then observed client IP.
 */
function classifyHostIpv4s(input) {
  const src = input && typeof input === "object" ? input : {};
  const interfaces = Array.isArray(src.interfaces) ? src.interfaces : [];
  const ec2 = src.ec2 && typeof src.ec2 === "object" ? src.ec2 : {};

  const internal_ip =
    (isRfc1918Ipv4(src.internal_ip) ? parseIpv4(src.internal_ip) : null) ||
    (isRfc1918Ipv4(ec2.private_ipv4) ? parseIpv4(ec2.private_ipv4) : null) ||
    firstInterfaceIpv4(interfaces, isRfc1918Ipv4) ||
    (isRfc1918Ipv4(src.primary_ip) ? parseIpv4(src.primary_ip) : null) ||
    null;

  const public_ip =
    (isPublicIpv4(src.public_ip) ? parseIpv4(src.public_ip) : null) ||
    (isPublicIpv4(ec2.public_ipv4) ? parseIpv4(ec2.public_ipv4) : null) ||
    firstInterfaceIpv4(interfaces, isPublicIpv4) ||
    (isPublicIpv4(src.observed_client_ip) ? parseIpv4(src.observed_client_ip) : null) ||
    null;

  return { internal_ip, public_ip };
}

function hostIpv4Candidates(input) {
  const src = input && typeof input === "object" ? input : {};
  const interfaces = Array.isArray(src.interfaces) ? src.interfaces : [];
  const ec2 = src.ec2 && typeof src.ec2 === "object" ? src.ec2 : {};
  const classified = classifyHostIpv4s(src);
  const raw = [
    classified.internal_ip,
    classified.public_ip,
    src.internal_ip,
    src.public_ip,
    src.primary_ip,
    src.observed_client_ip,
    ec2.private_ipv4,
    ec2.public_ipv4,
    ...interfaces.map((row) => (row && row.address) || null),
  ];
  const seen = new Set();
  const out = [];
  for (const value of raw) {
    const ip = parseIpv4(value);
    if (!ip || seen.has(ip)) continue;
    seen.add(ip);
    out.push(ip);
  }
  return out;
}

function headerValues(req, name) {
  const headers = req && req.headers ? req.headers : {};
  const v = headers[name];
  if (typeof v === "string") {
    return v
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
  }
  if (Array.isArray(v)) {
    return v
      .flatMap((item) => String(item).split(","))
      .map((part) => part.trim())
      .filter(Boolean);
  }
  return [];
}

/** Best-effort client IPv4 from the HTTP request (X-Forwarded-For, then socket). */
function requestClientIpv4(req) {
  const candidates = [
    ...headerValues(req, "x-forwarded-for"),
    ...headerValues(req, "x-real-ip"),
    req && req.socket && req.socket.remoteAddress,
  ];
  const parsed = [];
  for (const c of candidates) {
    const ip = parseIpv4(c);
    if (ip) parsed.push(ip);
  }
  return parsed.find((ip) => isPublicIpv4(ip)) || parsed[0] || null;
}

module.exports = {
  parseIpv4,
  isRfc1918Ipv4,
  isPublicIpv4,
  classifyHostIpv4s,
  hostIpv4Candidates,
  requestClientIpv4,
};
