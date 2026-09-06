const http = require("node:http");
const https = require("node:https");

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function isS3FilesApiPath(pathname) {
  return (
    pathname === "/api/v1/files" ||
    pathname === "/api/v1/files/object" ||
    pathname === "/api/v1/files/prefix" ||
    pathname === "/api/v1/files/roots"
  );
}

function proxyS3FilesRequest(req, res, origin, { sendJson, timeoutMs = 120_000 } = {}) {
  const base = String(origin || "").trim().replace(/\/+$/, "");
  if (!base) {
    sendJson(res, 503, { error: "s3_files_not_configured" });
    return;
  }

  let target;
  try {
    target = new URL(req.url || "/", `${base}/`);
  } catch {
    sendJson(res, 503, { error: "s3_files_not_configured" });
    return;
  }

  const lib = target.protocol === "https:" ? https : http;
  const headers = {};
  for (const [key, value] of Object.entries(req.headers || {})) {
    if (HOP_BY_HOP.has(String(key).toLowerCase())) continue;
    if (value == null) continue;
    headers[key] = value;
  }
  headers.host = target.host;

  const pReq = lib.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === "https:" ? 443 : 80),
      method: req.method,
      path: `${target.pathname}${target.search}`,
      headers,
    },
    (pRes) => {
      res.statusCode = pRes.statusCode || 502;
      for (const [key, value] of Object.entries(pRes.headers || {})) {
        if (HOP_BY_HOP.has(String(key).toLowerCase())) continue;
        if (value == null) continue;
        res.setHeader(key, value);
      }
      pRes.pipe(res);
    },
  );

  pReq.setTimeout(timeoutMs, () => {
    pReq.destroy(new Error("s3_files_timeout"));
  });
  pReq.on("error", (err) => {
    if (res.headersSent) {
      try {
        res.destroy();
      } catch {
        /* ignore */
      }
      return;
    }
    sendJson(res, 502, {
      error: "s3_files_unreachable",
      message: err && err.message ? err.message : String(err),
    });
  });
  req.pipe(pReq);
}

module.exports = { isS3FilesApiPath, proxyS3FilesRequest };
