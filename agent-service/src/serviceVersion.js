/** Placeholder versions apps send when they have no real version (e.g. jobber under PM2). */
function isUsableServiceVersion(v) {
  const s = v == null ? "" : String(v).trim();
  if (!s) return false;
  const n = s.toLowerCase();
  return n !== "0.0.0" && n !== "unknown" && n !== "n/a" && n !== "-";
}

/** First usable version wins; otherwise the first non-empty placeholder; otherwise null. */
function pickServiceVersion(...candidates) {
  for (const v of candidates) {
    if (isUsableServiceVersion(v)) return String(v).trim();
  }
  for (const v of candidates) {
    if (v != null && String(v).trim()) return String(v).trim();
  }
  return null;
}

module.exports = { isUsableServiceVersion, pickServiceVersion };
