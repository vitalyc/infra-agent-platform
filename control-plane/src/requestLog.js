function shouldLogApiRequest(pathname, method, { skipHeartbeat = true } = {}) {
  if (pathname === "/health") return false;
  if (pathname.startsWith("/public/")) return false;
  if (pathname.startsWith("/portal/assets/")) return false;
  if (skipHeartbeat && method === "POST" && /\/api\/v1\/agents\/[^/]+\/heartbeat$/.test(pathname)) {
    return false;
  }
  return pathname.startsWith("/api/") || pathname === "/auth" || pathname.startsWith("/auth/");
}

function createRequestLogger({ enabled = false, skipHeartbeat = true } = {}) {
  function attach(res, { method, pathname, search = "" }) {
    if (!enabled || !shouldLogApiRequest(pathname, method, { skipHeartbeat })) return;

    const started = process.hrtime.bigint();
    const label = `${method} ${pathname}${search}`;

    res.on("finish", () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      const status = res.statusCode || 0;
      const slowTag = ms >= 500 ? " slow" : "";
      // eslint-disable-next-line no-console
      console.log(`[api] ${label} ${status} ${ms.toFixed(1)}ms${slowTag}`);
    });
  }

  return { attach };
}

module.exports = {
  createRequestLogger,
  shouldLogApiRequest,
};
