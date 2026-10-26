/**
 * Rewrite a portal-built artifact URL so the agent downloads through a configured API base.
 *
 * The portal stores `window.location.origin` + `/api/v1/...`. Hosts that can only reach a
 * reverse proxy (for example `https://www.virtualott.com/infra`) must be given that base
 * instead. Anything before `/api/v1/` is replaced; S3 and other non-API URLs are left alone.
 *
 * @param {string} urlStr
 * @param {string} baseUrl origin plus optional path prefix, no trailing slash required
 * @returns {string}
 */
function applyAgentDownloadBase(urlStr, baseUrl) {
  const raw = String(urlStr || "");
  const root = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!raw || !root) return raw;
  const marker = "/api/v1/";
  const idx = raw.indexOf(marker);
  if (idx < 0) return raw;
  return root + raw.slice(idx);
}

module.exports = {
  applyAgentDownloadBase,
};
