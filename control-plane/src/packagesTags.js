const TAG_SEGMENT = /^[a-z0-9][a-z0-9_-]*$/;
const MAX_TAG_SEGMENTS = 3;

function isInjectoPackageKey(packageKey) {
  return String(packageKey || "")
    .toLowerCase()
    .startsWith("injecto-");
}

function normalizeTag(raw) {
  const value = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^\/+|\/+$/g, "");
  if (!value) return null;
  const segments = value.split("/").filter(Boolean);
  if (!segments.length || segments.length > MAX_TAG_SEGMENTS) return null;
  if (segments.some((seg) => !TAG_SEGMENT.test(seg))) return null;
  return segments.join("/");
}

function normalizeTags(rawTags) {
  const seen = new Set();
  const out = [];
  const list = Array.isArray(rawTags) ? rawTags : [];
  for (const item of list) {
    const tag = normalizeTag(item);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

function fallbackTags(packageKey) {
  return isInjectoPackageKey(packageKey) ? ["injecto"] : ["common"];
}

function effectiveTags(pkg) {
  const parsed = normalizeTags(pkg && pkg.tags);
  if (parsed.length) return parsed;
  return fallbackTags(pkg && pkg.package_key);
}

function effectiveDisplayName(pkg) {
  const key = String((pkg && pkg.package_key) || "");
  const name = String((pkg && pkg.display_name) || "").trim();
  return name || key;
}

function effectiveDescription(pkg) {
  return String((pkg && pkg.description) || "").trim();
}

function withEffectiveOperatorFields(pkg) {
  const row = pkg && typeof pkg === "object" ? pkg : {};
  return {
    ...row,
    display_name: effectiveDisplayName(row),
    description: effectiveDescription(row),
    tags: effectiveTags(row),
  };
}

function tagMatchesPrefix(tag, prefix) {
  const normalizedTag = normalizeTag(tag);
  const normalizedPrefix = normalizeTag(prefix);
  if (!normalizedTag || !normalizedPrefix) return false;
  return normalizedTag === normalizedPrefix || normalizedTag.startsWith(`${normalizedPrefix}/`);
}

function packageMatchesTagPrefix(pkg, prefix) {
  return effectiveTags(pkg).some((tag) => tagMatchesPrefix(tag, prefix));
}

/**
 * Filter catalog rows. Omit audience and tag → unchanged list (with effective operator fields).
 * `audience` only accepts `injecto` (stat contract). `tag` is a virtual folder prefix.
 */
function applyPackageCatalogFilter(packages, opts) {
  const rows = Array.isArray(packages) ? packages : [];
  const audienceRaw = String((opts && opts.audience) || "")
    .trim()
    .toLowerCase();
  const tagRaw = String((opts && opts.tag) || "").trim();

  if (audienceRaw && audienceRaw !== "injecto") {
    return { ok: false, error: "unknown_audience" };
  }

  const normalizedTag = tagRaw ? normalizeTag(tagRaw) : null;
  if (tagRaw && !normalizedTag) {
    return { ok: false, error: "invalid_tag" };
  }

  if (audienceRaw && normalizedTag && normalizedTag !== audienceRaw) {
    return { ok: false, error: "audience_tag_mismatch" };
  }

  const prefix = normalizedTag || (audienceRaw ? audienceRaw : null);
  const mapped = rows.map(withEffectiveOperatorFields);
  if (!prefix) {
    return { ok: true, audience: null, tag: null, packages: mapped };
  }

  const filtered = mapped.filter((pkg) => {
    if (packageMatchesTagPrefix(pkg, prefix)) return true;
    if (audienceRaw === "injecto" && isInjectoPackageKey(pkg.package_key)) return true;
    return false;
  });

  return {
    ok: true,
    audience: audienceRaw || null,
    tag: prefix,
    packages: filtered,
  };
}

function applyPackageAudience(packages, audienceRaw) {
  return applyPackageCatalogFilter(packages, { audience: audienceRaw });
}

module.exports = {
  isInjectoPackageKey,
  normalizeTag,
  normalizeTags,
  fallbackTags,
  effectiveTags,
  effectiveDisplayName,
  effectiveDescription,
  withEffectiveOperatorFields,
  tagMatchesPrefix,
  packageMatchesTagPrefix,
  applyPackageCatalogFilter,
  applyPackageAudience,
};
