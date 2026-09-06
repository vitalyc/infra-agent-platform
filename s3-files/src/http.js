const fs = require("node:fs");
const path = require("node:path");

function sendJson(res, status, obj) {
  const data = Buffer.from(JSON.stringify(obj), "utf8");
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Length", data.length);
  res.end(data);
}

function sendText(res, status, text, contentType = "text/plain; charset=utf-8") {
  const data = Buffer.from(String(text || ""), "utf8");
  res.statusCode = status;
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Length", data.length);
  res.end(data);
}

function readRequestBuffer(req, maxBytes) {
  const limit = Number(maxBytes) > 0 ? Number(maxBytes) : 25 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      if (tooLarge) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > limit) {
        tooLarge = true;
        reject(Object.assign(new Error("payload_too_large"), { code: "payload_too_large" }));
        try {
          req.destroy();
        } catch {
          /* ignore */
        }
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (tooLarge) return;
      resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

function pipeS3BodyToResponse(res, obj) {
  res.statusCode = 200;
  res.setHeader("Content-Type", obj.contentType || "application/octet-stream");
  if (obj.contentLength != null && Number.isFinite(Number(obj.contentLength))) {
    res.setHeader("Content-Length", Number(obj.contentLength));
  }
  if (obj.etag) res.setHeader("ETag", `"${obj.etag}"`);
  if (obj.contentDisposition) res.setHeader("Content-Disposition", obj.contentDisposition);
  const body = obj.body;
  if (!body) {
    res.end();
    return;
  }
  if (typeof body.pipe === "function") {
    body.on("error", () => {
      try {
        res.destroy();
      } catch {
        /* ignore */
      }
    });
    body.pipe(res);
    return;
  }
  (async () => {
    try {
      for await (const chunk of body) {
        if (!res.write(chunk)) {
          await new Promise((resolve) => res.once("drain", resolve));
        }
      }
      res.end();
    } catch {
      try {
        res.destroy();
      } catch {
        /* ignore */
      }
    }
  })();
}

function setNoStoreHeaders(res) {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
}

function getContentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".ico":
      return "image/x-icon";
    case ".map":
      return "application/json; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}

function safePublicPath(publicRoot, urlPath) {
  const decoded = decodeURIComponent(String(urlPath || "/"));
  const rel = decoded.replace(/^\/+/, "");
  const resolved = path.resolve(publicRoot, rel);
  const root = path.resolve(publicRoot);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;
  return resolved;
}

function tryServeStatic(res, publicRoot, urlPath, { indexFile = "index.html" } = {}) {
  let filePath = safePublicPath(publicRoot, urlPath);
  if (!filePath) return false;
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (stat.isDirectory()) {
    filePath = path.join(filePath, indexFile);
    try {
      stat = fs.statSync(filePath);
    } catch {
      return false;
    }
  }
  if (!stat.isFile()) return false;
  res.statusCode = 200;
  res.setHeader("Content-Type", getContentType(filePath));
  res.setHeader("Content-Length", stat.size);
  fs.createReadStream(filePath).pipe(res);
  return true;
}

function contentDisposition(filename, { inline = false } = {}) {
  const base = String(filename || "download").replace(/[\r\n"]/g, "_");
  const type = inline ? "inline" : "attachment";
  const ascii = base.replace(/[^\x20-\x7E]/g, "_");
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(base)}`;
}

function getBearerToken(req) {
  const auth = req.headers && req.headers.authorization;
  if (!auth) return null;
  const m = String(auth).match(/^Bearer\s+(.+)$/i);
  return m ? m[1] : null;
}

module.exports = {
  sendJson,
  sendText,
  readRequestBuffer,
  pipeS3BodyToResponse,
  setNoStoreHeaders,
  getContentType,
  tryServeStatic,
  contentDisposition,
  getBearerToken,
};
