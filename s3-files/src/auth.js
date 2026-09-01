const express = require("express");
const cookieParser = require("cookie-parser");
const {
  createAuthServiceClient,
  createAuthBffRouter,
  createAuthMiddleware,
  cookieNames,
} = require("@tgitech/auth-service-client");
const { isAdminFromRoles, capabilitiesFor, parseAdminRoles } = require("./keys");
const { sendJson, getBearerToken } = require("./http");

const REFRESH_COOKIE_MAX_AGE = 14 * 24 * 3600;
const REMOTE_ME_CACHE_MAX_MS = 60_000;

/**
 * Same humans as the Operations Portal. If auth-service has no `s3-files` product yet,
 * fall back to control-plane / infra-admin grants.
 */
const PRODUCT_ACCESS_ALIASES = {
  "s3-files": ["control-plane", "infra-admin"],
  "control-plane": ["infra-admin"],
  "infra-admin": ["control-plane"],
};

function getMeProductIdCandidates(requestedProductId) {
  const requested = String(requestedProductId || "").trim();
  if (!requested) return [requestedProductId];
  return [requested, ...(PRODUCT_ACCESS_ALIASES[requested] || [])];
}

function resolveAuthServiceOrigin(baseUrl) {
  let s = String(baseUrl || "")
    .trim()
    .replace(/\/+$/, "");
  if (!s) return "";
  if (s.endsWith("/auth")) s = s.slice(0, -5);
  return s;
}

function parseCookiesIntoReq(req) {
  if (req.cookies && Object.keys(req.cookies).length) return;
  req.cookies = {};
  const raw = req.headers && req.headers.cookie ? String(req.headers.cookie) : "";
  if (!raw) return;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      req.cookies[key] = decodeURIComponent(val);
    } catch {
      req.cookies[key] = val;
    }
  }
}

function pickAccessToken(req) {
  const c = req.cookies;
  if (!c || typeof c !== "object") return null;
  const primary = c[cookieNames.access];
  if (primary && String(primary).trim()) return String(primary).trim();
  for (const name of ["accessToken", "token"]) {
    const v = c[name];
    if (v && String(v).trim()) return String(v).trim();
  }
  return null;
}

function pickRefreshToken(req) {
  const c = req.cookies;
  if (!c || typeof c !== "object") return null;
  const v = c[cookieNames.refresh];
  return v && String(v).trim() ? String(v).trim() : null;
}

function appendSetCookie(res, cookieValue) {
  const existing = res.getHeader("Set-Cookie");
  if (!existing) {
    res.setHeader("Set-Cookie", [cookieValue]);
    return;
  }
  const arr = Array.isArray(existing) ? existing : [String(existing)];
  arr.push(cookieValue);
  res.setHeader("Set-Cookie", arr);
}

function cookieLine(name, value, opts) {
  const secure = opts && opts.secure ? "; Secure" : "";
  const maxAge = opts && typeof opts.maxAge === "number" ? `; Max-Age=${Math.max(0, Math.floor(opts.maxAge))}` : "";
  return `${name}=${encodeURIComponent(value || "")}; Path=/; HttpOnly; SameSite=Lax${secure}${maxAge}`;
}

function collectRoles(me) {
  const out = [];
  if (Array.isArray(me && me.roles)) out.push(...me.roles);
  if (Array.isArray(me && me.groups)) out.push(...me.groups);
  return out;
}

function buildSession(me, adminRoles) {
  const id = String((me && (me.user_id || me.email)) || "anonymous");
  const roles = collectRoles(me);
  const isAdmin = isAdminFromRoles(roles, adminRoles);
  return {
    ok: true,
    user: {
      id,
      display_name: (me && (me.email || me.display_name)) || id,
      email: (me && me.email) || null,
      groups: roles,
    },
    is_admin: isAdmin,
    capabilities: capabilitiesFor(isAdmin),
  };
}

function createAuth(config) {
  const origin = resolveAuthServiceOrigin(config.AUTH_SERVICE_BASE_URL);
  const uiToken = String(config.S3_FILES_UI_TOKEN || "").trim();
  const adminRoles = parseAdminRoles(config.S3_FILES_ADMIN_ROLES);
  const verbose = Boolean(config.S3_FILES_AUTH_VERBOSE);

  if (!origin) {
    return createBearerAuth({ uiToken, adminRoles, verbose });
  }

  const productId = String(config.AUTH_SERVICE_PRODUCT_ID || "s3-files").trim();
  const issuer = String(config.AUTH_SERVICE_ISSUER || `${origin}/auth`)
    .trim()
    .replace(/\/+$/, "");
  const audience = String(config.AUTH_SERVICE_AUDIENCE || "platform-services").trim();
  const cookieSecure = Boolean(config.COGNITO_COOKIE_SECURE);
  const jwksUrl = `${issuer}/.well-known/jwks.json`;

  const authClient = createAuthServiceClient({ baseUrl: origin });
  const verifyMiddleware = createAuthMiddleware({ jwksUrl, issuer, audience });
  const remoteMeCache = new Map();

  const bffRouter = createAuthBffRouter({
    authClient,
    productId,
    routeSet: "auth-root",
    loginJsonBody: "dtcad",
    legacyCookieAliases: ["accessToken"],
    cookie: { secure: cookieSecure },
  });

  function applyTokenCookiesHttp(res, tokens) {
    const accessMaxAge = Number(tokens.expires_in) > 0 ? Number(tokens.expires_in) : 900;
    appendSetCookie(res, cookieLine(cookieNames.access, tokens.access_token, { secure: cookieSecure, maxAge: accessMaxAge }));
    appendSetCookie(res, cookieLine(cookieNames.refresh, tokens.refresh_token, { secure: cookieSecure, maxAge: REFRESH_COOKIE_MAX_AGE }));
    appendSetCookie(res, cookieLine("accessToken", tokens.access_token, { secure: cookieSecure, maxAge: accessMaxAge }));
  }

  function applyTokenCookiesExpress(res, tokens) {
    const base = { httpOnly: true, sameSite: "lax", secure: cookieSecure, path: "/" };
    const accessMaxAge = Number(tokens.expires_in) > 0 ? Number(tokens.expires_in) : 900;
    res.cookie(cookieNames.access, tokens.access_token, { ...base, maxAge: accessMaxAge });
    res.cookie(cookieNames.refresh, tokens.refresh_token, { ...base, maxAge: REFRESH_COOKIE_MAX_AGE });
    res.cookie("accessToken", tokens.access_token, { ...base, maxAge: accessMaxAge });
  }

  function syncReqCookies(req, tokens) {
    if (!req.cookies) req.cookies = {};
    req.cookies[cookieNames.access] = tokens.access_token;
    req.cookies[cookieNames.refresh] = tokens.refresh_token;
    req.cookies.accessToken = tokens.access_token;
  }

  async function refreshSessionTokens(req, res, { expressCookies = false } = {}) {
    const refreshToken = pickRefreshToken(req);
    if (!refreshToken) return null;
    try {
      const out = await authClient.refresh({ refreshToken });
      if (expressCookies) applyTokenCookiesExpress(res, out);
      else applyTokenCookiesHttp(res, out);
      syncReqCookies(req, out);
      return out.access_token;
    } catch (err) {
      if (verbose) {
        // eslint-disable-next-line no-console
        console.warn("[auth] refresh failed:", err && err.message ? err.message : err);
      }
      return null;
    }
  }

  async function verifyAccessToken(req) {
    return new Promise((resolve) => {
      const mockRes = {
        statusCode: 200,
        headersSent: false,
        status(code) {
          this.statusCode = Number(code) || 500;
          return this;
        },
        json() {
          this.headersSent = true;
          resolve(null);
        },
      };
      verifyMiddleware(req, mockRes, () => resolve(req.auth || null));
    });
  }

  async function fetchMeProfile(accessToken) {
    let lastErr = null;
    for (const candidate of getMeProductIdCandidates(productId)) {
      try {
        return await authClient.me({ accessToken, productId: candidate });
      } catch (err) {
        lastErr = err;
        const status = err && err.status ? err.status : null;
        if (status === 401 || status === 403) continue;
        throw err;
      }
    }
    throw lastErr;
  }

  async function resolveAuthFromRemote(accessToken) {
    const now = Date.now();
    const cached = remoteMeCache.get(accessToken);
    if (cached && cached.expiresAt > now) return cached;

    const me = await fetchMeProfile(accessToken);
    const expiresAt = now + REMOTE_ME_CACHE_MAX_MS;
    const entry = { me, expiresAt };
    remoteMeCache.set(accessToken, entry);
    if (remoteMeCache.size > 200) {
      for (const [key, value] of remoteMeCache) {
        if (value.expiresAt <= now) remoteMeCache.delete(key);
      }
    }
    return entry;
  }

  async function ensureAccessToken(req, res, { expressCookies = false } = {}) {
    parseCookiesIntoReq(req);
    let accessToken = pickAccessToken(req) || getBearerToken(req);
    if (accessToken) return accessToken;
    return refreshSessionTokens(req, res, { expressCookies });
  }

  async function ensureSessionProfile(req, res, { expressCookies = false } = {}) {
    let accessToken = await ensureAccessToken(req, res, { expressCookies });
    if (!accessToken) return null;

    try {
      const { me } = await resolveAuthFromRemote(accessToken);
      return { accessToken, me };
    } catch (err) {
      const status = err.status || 500;
      if (status !== 401) throw err;
    }

    accessToken = await refreshSessionTokens(req, res, { expressCookies });
    if (!accessToken) return null;
    const { me } = await resolveAuthFromRemote(accessToken);
    return { accessToken, me };
  }

  const expressApp = express();
  expressApp.use(express.json({ limit: "64kb" }));
  expressApp.use(cookieParser());

  expressApp.use((req, res, next) => {
    if (req.method === "GET" && (req.path === "/me" || req.url === "/me" || req.url.startsWith("/me?"))) {
      return next("route");
    }
    return bffRouter(req, res, next);
  });

  expressApp.get("/me", async (req, res) => {
    try {
      const session = await ensureSessionProfile(req, res, { expressCookies: true });
      if (!session) {
        return res.status(401).json({ error: "Not authenticated" });
      }
      return res.json(buildSession(session.me, adminRoles));
    } catch (err) {
      const status = err.status || 500;
      const body =
        err.body && typeof err.body === "object" && !Array.isArray(err.body)
          ? { ...err.body }
          : { error: String(err.message || "Auth service error") };
      if (!body.error && body.message) body.error = body.message;
      return res.status(status).json(body);
    }
  });

  function handleAuthRequest(req, res) {
    const prefix = "/auth";
    const originalUrl = req.url;
    if (req.url === prefix || req.url.startsWith(`${prefix}?`)) {
      req.url = req.url === prefix ? "/" : `/${req.url.slice(prefix.length + 1)}`;
    } else if (req.url.startsWith(`${prefix}/`)) {
      req.url = req.url.slice(prefix.length) || "/";
    }
    expressApp(req, res, () => {
      req.url = originalUrl;
      if (!res.headersSent) {
        res.statusCode = 404;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "not_found" }));
      }
    });
  }

  async function authorizeRequest(req, res, { requireAdmin = false } = {}) {
    try {
      const session = await ensureSessionProfile(req, res, { expressCookies: false });
      if (!session) {
        sendJson(res, 401, { error: "unauthorized" });
        return null;
      }
      const built = buildSession(session.me, adminRoles);
      req.auth = { me: session.me, ...built };
      req.portalUserId = built.user.id;
      if (requireAdmin && !built.is_admin) {
        sendJson(res, 403, { error: "forbidden", detail: "admin_required" });
        return null;
      }
      if (verbose) {
        // eslint-disable-next-line no-console
        console.log(`[auth] ok user=${built.user.id} admin=${built.is_admin}`);
      }
      return built;
    } catch (err) {
      const status = err.status === 403 ? 403 : 401;
      const body = err.body && typeof err.body === "object" ? err.body : { error: err.message || "unauthorized" };
      sendJson(res, status, body);
      return null;
    }
  }

  global.fetch(jwksUrl).catch(() => {});

  return {
    mode: "auth-service",
    enabled: true,
    productId,
    issuer,
    audience,
    handleAuthRequest,
    authorizeRequest,
    buildSession,
  };
}

function createBearerAuth({ uiToken, adminRoles, verbose }) {
  const fakeMe = {
    user_id: "legacy-operator",
    email: "legacy-operator",
    roles: parseAdminRoles(adminRoles),
  };

  function handleAuthRequest(req, res) {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/auth/me") {
      if (!authorizeBearer(req)) {
        sendJson(res, 401, { error: "unauthorized" });
        return;
      }
      sendJson(res, 200, buildSession(fakeMe, adminRoles));
      return;
    }
    if (req.method === "POST" && url.pathname === "/auth/logout") {
      sendJson(res, 200, { ok: true });
      return;
    }
    sendJson(res, 404, { error: "not_found" });
  }

  function authorizeBearer(req) {
    if (!uiToken) return false;
    const token = getBearerToken(req);
    if (token && token === uiToken) return true;
    parseCookiesIntoReq(req);
    const cookieTok = req.cookies && (req.cookies.accessToken || req.cookies.token);
    return Boolean(cookieTok && cookieTok === uiToken);
  }

  async function authorizeRequest(req, res, { requireAdmin = false } = {}) {
    if (!authorizeBearer(req)) {
      sendJson(res, 401, { error: "unauthorized" });
      return null;
    }
    const built = buildSession(fakeMe, adminRoles);
    req.auth = { me: fakeMe, ...built };
    req.portalUserId = built.user.id;
    if (requireAdmin && !built.is_admin) {
      sendJson(res, 403, { error: "forbidden", detail: "admin_required" });
      return null;
    }
    if (verbose) {
      // eslint-disable-next-line no-console
      console.log(`[auth] bearer ok admin=${built.is_admin}`);
    }
    return built;
  }

  return {
    mode: "bearer",
    enabled: Boolean(uiToken),
    handleAuthRequest,
    authorizeRequest,
    buildSession,
  };
}

module.exports = {
  createAuth,
  buildSession,
  getMeProductIdCandidates,
  resolveAuthServiceOrigin,
};
