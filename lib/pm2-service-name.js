/**
 * Resolve PM2 process name for a registered service instance.
 * Apps may set tags.pm2_name; otherwise service_type is used.
 */
function resolvePm2ProcessName(service) {
  const s = service && typeof service === "object" ? service : {};
  const tags = s.tags && typeof s.tags === "object" ? s.tags : {};
  const group = s.group && typeof s.group === "object" ? s.group : {};
  const serviceType = String(s.service_type || s.service || "").trim();
  const candidates = [
    tags.pm2_name,
    tags.pm2Name,
    group.pm2_name,
    group.pm2Name,
    tags.name,
    group.name,
    serviceType,
  ];
  for (const value of candidates) {
    const name = String(value || "").trim();
    if (name) return name;
  }
  return null;
}

module.exports = { resolvePm2ProcessName };
