const PLACEHOLDER_KEY = "000000000000";

/** 12 hex digits, no separators. Null if missing, malformed, or all-zero. */
function macKey(value) {
  const hex = String(value || "")
    .toLowerCase()
    .replace(/[^0-9a-f]/g, "");
  if (hex.length !== 12) return null;
  if (hex === PLACEHOLDER_KEY) return null;
  return hex;
}

/** Canonical `aa:bb:cc:dd:ee:ff`, or null. */
function formatMacAddress(value) {
  const key = macKey(value);
  if (!key) return null;
  return key.match(/.{2}/g).join(":");
}

function uniqueMacs(values) {
  const seen = new Set();
  const out = [];
  const list = Array.isArray(values) ? values : [];
  for (const v of list) {
    const formatted = formatMacAddress(v);
    if (!formatted) continue;
    const key = macKey(formatted);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(formatted);
  }
  return out;
}

module.exports = {
  macKey,
  formatMacAddress,
  uniqueMacs,
};
