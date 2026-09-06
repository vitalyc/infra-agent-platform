const http = require("node:http");
const path = require("node:path");
const config = require("./config");
const { createAuth } = require("./auth");
const { createS3Store } = require("./s3Store");
const {
  sendJson,
  readRequestBuffer,
  pipeS3BodyToResponse,
  setNoStoreHeaders,
  tryServeStatic,
  contentDisposition,
} = require("./http");
const { isSafeRelativeKey, stripTrailingSlash } = require("./keys");

const PUBLIC_ROOT = path.join(__dirname, "..", "public");

function queryParam(url, name) {
  const v = url.searchParams.get(name);
  return v == null ? "" : String(v);
}

function isNotFoundError(err) {
  const name = err && (err.name || err.Code || err.code);
  const status = err && (err.$metadata && err.$metadata.httpStatusCode);
  return name === "NoSuchKey" || name === "NotFound" || status === 404;
}

async function main() {
  const bind = config.S3_FILES_BIND;
  const port = config.S3_FILES_PORT;
  const maxUpload = config.S3_FILES_MAX_UPLOAD_BYTES;
  const auth = createAuth(config);
  const store = createS3Store(config);

  if (!store.enabled) {
    throw new Error(
      "No S3 roots configured. Set the same CONTROL_PLANE_*_S3_BUCKET vars as control-plane (commands, installator, models, logs).",
    );
  }

  function rootId(url) {
    return queryParam(url, "root") || store.defaultRootId;
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;
    const method = String(req.method || "GET").toUpperCase();

    try {
      if (method === "GET" && pathname === "/health") {
        const loc = store.describe();
        return sendJson(res, 200, {
          ok: true,
          service: "s3-files",
          auth: auth.mode,
          default_root: loc.default_root,
          roots: loc.roots,
        });
      }

      if (pathname === "/auth" || pathname.startsWith("/auth/")) {
        return auth.handleAuthRequest(req, res);
      }

      if (pathname === "/api/v1/session" && method === "GET") {
        const session = await auth.authorizeRequest(req, res);
        if (!session) return;
        return sendJson(res, 200, session);
      }

      if (pathname === "/api/v1/files/roots" && method === "GET") {
        const session = await auth.authorizeRequest(req, res);
        if (!session) return;
        const loc = store.describe();
        return sendJson(res, 200, { ...loc, capabilities: session.capabilities });
      }

      if (pathname === "/api/v1/files" && method === "GET") {
        const session = await auth.authorizeRequest(req, res);
        if (!session) return;
        const prefix = queryParam(url, "prefix");
        const continuationToken = queryParam(url, "continuation_token") || null;
        const listing = await store.list({ root: rootId(url), prefix, continuationToken });
        return sendJson(res, 200, { ...listing, capabilities: session.capabilities });
      }

      if (pathname === "/api/v1/files/object" && (method === "GET" || method === "HEAD")) {
        const session = await auth.authorizeRequest(req, res);
        if (!session) return;
        const key = queryParam(url, "key");
        if (!key || !isSafeRelativeKey(key, { allowTrailingSlash: false })) {
          return sendJson(res, 400, { error: "invalid_key" });
        }
        const root = rootId(url);
        if (method === "HEAD") {
          const meta = await store.head(root, key);
          res.statusCode = 200;
          res.setHeader("Content-Type", meta.content_type);
          res.setHeader("Content-Length", meta.size);
          res.setHeader("Last-Modified", meta.last_modified || "");
          res.setHeader("Content-Disposition", contentDisposition(meta.name));
          return res.end();
        }
        const obj = await store.open(root, key);
        return pipeS3BodyToResponse(res, {
          ...obj,
          contentDisposition: contentDisposition(obj.name),
        });
      }

      if (pathname === "/api/v1/files/object" && method === "PUT") {
        const session = await auth.authorizeRequest(req, res, { requireAdmin: true });
        if (!session) return;
        const key = queryParam(url, "key");
        if (!key || !isSafeRelativeKey(key, { allowTrailingSlash: false })) {
          return sendJson(res, 400, { error: "invalid_key" });
        }
        const body = await readRequestBuffer(req, maxUpload);
        const contentType = String(req.headers["content-type"] || "application/octet-stream").split(";")[0].trim();
        const out = await store.put({ root: rootId(url), relativeKey: key, body, contentType });
        return sendJson(res, 200, out);
      }

      if (pathname === "/api/v1/files/object" && method === "DELETE") {
        const session = await auth.authorizeRequest(req, res, { requireAdmin: true });
        if (!session) return;
        const key = queryParam(url, "key");
        if (!key || !isSafeRelativeKey(key, { allowTrailingSlash: false })) {
          return sendJson(res, 400, { error: "invalid_key" });
        }
        const out = await store.remove(rootId(url), key);
        return sendJson(res, 200, out);
      }

      if (pathname === "/api/v1/files/prefix" && method === "PUT") {
        const session = await auth.authorizeRequest(req, res, { requireAdmin: true });
        if (!session) return;
        const prefix = queryParam(url, "prefix") || queryParam(url, "key");
        if (!prefix || !isSafeRelativeKey(prefix.endsWith("/") ? prefix : `${stripTrailingSlash(prefix)}/`)) {
          return sendJson(res, 400, { error: "invalid_key" });
        }
        const out = await store.putFolder(rootId(url), prefix);
        return sendJson(res, 200, out);
      }

      if ((method === "GET" || method === "HEAD") && (pathname === "/" || pathname === "/index.html")) {
        setNoStoreHeaders(res);
        if (tryServeStatic(res, PUBLIC_ROOT, "/index.html")) return;
      }

      if ((method === "GET" || method === "HEAD") && (pathname === "/login" || pathname === "/login.html")) {
        setNoStoreHeaders(res);
        if (tryServeStatic(res, PUBLIC_ROOT, "/login.html")) return;
      }

      if (method === "GET" || method === "HEAD") {
        if (tryServeStatic(res, PUBLIC_ROOT, pathname)) return;
      }

      sendJson(res, 404, { error: "not_found" });
    } catch (err) {
      if (err && (err.code === "payload_too_large" || err.message === "payload_too_large")) {
        return sendJson(res, 413, { error: "payload_too_large", max_bytes: maxUpload });
      }
      if (err && err.message === "invalid_key") {
        return sendJson(res, 400, { error: "invalid_key" });
      }
      if (err && err.message === "unknown_root") {
        return sendJson(res, 404, { error: "unknown_root" });
      }
      if (isNotFoundError(err)) {
        return sendJson(res, 404, { error: "not_found" });
      }
      // eslint-disable-next-line no-console
      console.error("[s3-files]", err && err.stack ? err.stack : err);
      if (!res.headersSent) sendJson(res, 500, { error: "internal_error" });
    }
  });

  server.listen(port, bind, () => {
    const loc = store.describe();
    const uris = loc.roots.map((r) => r.s3_uri).join(" ");
    // eslint-disable-next-line no-console
    console.log(`[s3-files] listening on http://${bind}:${port} roots=${uris} auth=${auth.mode}`);
  });
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error("[s3-files] failed to start:", err);
  process.exit(1);
});
