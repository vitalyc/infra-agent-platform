function isInjectoPackageKey(packageKey) {
  return String(packageKey || "")
    .toLowerCase()
    .startsWith("injecto-");
}

/**
 * Filter catalog rows for Dashboard. Omit audience → unchanged list.
 * Only supported audience is `injecto` (package_key prefix).
 */
function applyPackageAudience(packages, audienceRaw) {
  const audience = String(audienceRaw || "")
    .trim()
    .toLowerCase();
  const rows = Array.isArray(packages) ? packages : [];
  if (!audience) return { ok: true, audience: null, packages: rows };
  if (audience !== "injecto") return { ok: false, error: "unknown_audience" };
  return {
    ok: true,
    audience: "injecto",
    packages: rows.filter((p) => isInjectoPackageKey(p && p.package_key)),
  };
}

module.exports = {
  isInjectoPackageKey,
  applyPackageAudience,
};
