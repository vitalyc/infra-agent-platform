const express = require("express");
const cookieParser = require("cookie-parser");
const {
  createAuthServiceClient,
  createAuthBffRouter,
  createAuthMiddleware,
  cookieNames,
} = require("@tgitech/auth-service-client");
const { getPlaneVersion } = require("./planeVersion");

const REFRESH_COOKIE_MAX_AGE = 14 * 24 * 3600;
const REMOTE_ME_CACHE_MAX_MS = 60_000;

// Product RBAC aliasing: `infra-admin` should grant access to `control-plane` as well.
const PRODUCT_ACCESS_ALIASES = {
  "control-plane": ["infra-admin"],
  "infra-admin": ["control-plane"],
};

function getMeProductIdCandidates(requestedProductId) {
  const requested = String(requestedProductId || "").trim();
  if (!requested) return [requestedProductId];
  return [requested, ...(PRODUCT_ACCESS_ALIASES[requested] || [])];
}

function normalizeAllowedProductsScope(me) {
  const allowed = Array.isArray(me && me.allowed_products) ? me.allowed_products.map((p) => String(p)) : null;
  // Backward compatible: if auth-service doesn't provide allowed_products, don't break UI.
  if (!allowed) return ["*"];

  const set = new Set(allowed);
  if (set.has("infra-admin")) set.add("control-plane");
  if (set.has("control-plane")) set.add("infra-admin");
  return Array.from(set);
}

function decodeJwtExpMs(token) {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return null;
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return typeof payload.exp === "number" ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

function decodeJwtIss(token) {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return null;
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return payload.iss != null ? String(payload.iss) : null;
  } catch {
    return null;
  }
}

function resolveAuthServiceOrigin(baseUrl) {
  let s = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!s) return "";
  if (s.endsWith("/auth")) s = s.slice(0, -5);
  return s;
}

function buildPortalAuthSession(me) {
  const id = String(me.user_id || me.email || "anonymous");
  return {
    ok: true,
    plane_version: getPlaneVersion(),
    user: {
      id,
      display_name: me.email || id,
      email: me.email || null,
      groups: Array.isArray(me.roles) ? me.roles : [],
    },
    scope: {
      environments: ["*"],
      products: normalizeAllowedProductsScope(me),
    },
  };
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

function getBearerToken(req) {
  const auth = req.headers["authorization"];
  if (!auth) return null;
  const m = String(auth).match(/^Bearer\s+(.+)$/i);
  return m ? m[1] : null;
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

function createAuthIntegration(config) {
  const origin = resolveAuthServiceOrigin(config.AUTH_SERVICE_BASE_URL);
  if (!origin) return null;

  const productId = String(config.AUTH_SERVICE_PRODUCT_ID || "control-plane").trim();
  const issuer = String(config.AUTH_SERVICE_ISSUER || `${origin}/auth`).trim().replace(/\/+$/, "");
  const audience = String(config.AUTH_SERVICE_AUDIENCE || "platform-services").trim();
  const cookieSecure = Boolean(config.COGNITO_COOKIE_SECURE);
  const authVerbose = Boolean(config.CONTROL_PLANE_AUTH_VERBOSE);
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
    appendSetCookie(
      res,
      cookieLine(cookieNames.access, tokens.access_token, { secure: cookieSecure, maxAge: accessMaxAge }),
    );
    appendSetCookie(
      res,
      cookieLine(cookieNames.refresh, tokens.refresh_token, { secure: cookieSecure, maxAge: REFRESH_COOKIE_MAX_AGE }),
    );
    appendSetCookie(
      res,
      cookieLine("accessToken", tokens.access_token, { secure: cookieSecure, maxAge: accessMaxAge }),
    );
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
      if (authVerbose) {
        // eslint-disable-next-line no-console
        console.log("[auth] session refreshed (new access token applied to cookies)");
      }
      return out.access_token;
    } catch (err) {
      if (authVerbose) {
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

  /** Local JWKS verify (+ refresh). No remote /me — fast path for /api/* polling. */
  async function verifyAccessTokenLocal(req, res, { expressCookies = false, allowRefresh = true } = {}) {
    parseCookiesIntoReq(req);
    let accessToken = pickAccessToken(req) || getBearerToken(req);

    async function verifyToken(token) {
      if (!token) return null;
      const probe = {
        headers: { ...(req.headers || {}), authorization: `Bearer ${token}` },
        cookies: { ...(req.cookies || {}), [cookieNames.access]: token, accessToken: token },
      };
      return verifyAccessToken(probe);
    }

    let auth = await verifyToken(accessToken);
    if (auth) return { accessToken, auth };

    if (!allowRefresh) return null;

    const refreshed = await refreshSessionTokens(req, res, { expressCookies });
    if (!refreshed) return null;

    auth = await verifyToken(refreshed);
    if (!auth) return null;
    return { accessToken: refreshed, auth };
  }

  async function fetchMeProfile(accessToken) {
    let lastErr = null;
    for (const candidate of getMeProductIdCandidates(productId)) {
      try {
        return await authClient.me({ accessToken, productId: candidate });
      } catch (err) {
        lastErr = err;
        const status = err && err.status ? err.status : null;
        // Try alias products when auth-service denies the requested productId.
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
    const auth = { userId: me.user_id, email: me.email, me, raw: me };
    const portalUserId = String(me.user_id || me.email || "anonymous");
    const jwtExpMs = decodeJwtExpMs(accessToken);
    const expiresAt = jwtExpMs
      ? Math.min(jwtExpMs, now + REMOTE_ME_CACHE_MAX_MS)
      : now + REMOTE_ME_CACHE_MAX_MS;
    const entry = { auth, portalUserId, expiresAt };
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

  /** Remote /me for portal profile (allowed_products, roles). Used by GET /auth/me only. */
  async function ensureSessionProfile(req, res, { expressCookies = false } = {}) {
    let accessToken = await ensureAccessToken(req, res, { expressCookies });
    if (!accessToken) return null;

    try {
      const me = await fetchMeProfile(accessToken);
      return { accessToken, me };
    } catch (err) {
      const status = err.status || 500;
      if (status !== 401) throw err;
      if (authVerbose) {
        // eslint-disable-next-line no-console
        console.log("[auth] /me rejected token, attempting refresh");
      }
    }

    accessToken = await refreshSessionTokens(req, res, { expressCookies });
    if (!accessToken) return null;

    const me = await fetchMeProfile(accessToken);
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
      const { me } = session;
      if (authVerbose) {
        // eslint-disable-next-line no-console
        console.log(
          `[auth] /auth/me user_id=${me.user_id || "-"} email=${me.email || "-"} product=${me.product_id || "-"} allowed_products=${JSON.stringify(me.allowed_products || [])}`,
        );
      }
      return res.json(buildPortalAuthSession(me));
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

  async function authorizeUiRequest(req, res) {
    try {
      const local = await verifyAccessTokenLocal(req, res, { expressCookies: false, allowRefresh: true });
      if (local) {
        req.auth = local.auth;
        req.portalUserId = String(local.auth.userId || local.auth.email || "anonymous");
        if (authVerbose) {
          // eslint-disable-next-line no-console
          console.log(`[auth] authorize ok (local jwt) user_id=${req.portalUserId}`);
        }
        return true;
      }

      let accessToken = await ensureAccessToken(req, res, { expressCookies: false });
      if (!accessToken) {
        res.statusCode = 401;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: "unauthorized" }));
        return false;
      }

      if (authVerbose) {
        const tokenIss = decodeJwtIss(accessToken);
        if (tokenIss && tokenIss !== issuer) {
          // eslint-disable-next-line no-console
          console.warn(`[auth] jwt iss mismatch token=${tokenIss} configured=${issuer} (using remote /me)`);
        }
      }

      try {
        const remote = await resolveAuthFromRemote(accessToken);
        req.auth = remote.auth;
        req.portalUserId = remote.portalUserId;
        if (authVerbose) {
          // eslint-disable-next-line no-console
          console.log(`[auth] authorize ok (remote /me) user_id=${req.portalUserId}`);
        }
        return true;
      } catch (err) {
        if ((err.status || 500) !== 401) throw err;
        accessToken = await refreshSessionTokens(req, res, { expressCookies: false });
        if (!accessToken) {
          res.statusCode = 401;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: "unauthorized" }));
          return false;
        }
        const remote = await resolveAuthFromRemote(accessToken);
        req.auth = remote.auth;
        req.portalUserId = remote.portalUserId;
        return true;
      }
    } catch (err) {
      const status = err.status === 403 ? 403 : 401;
      const body =
        err.body && typeof err.body === "object"
          ? err.body
          : { error: err.message || "unauthorized" };
      res.statusCode = status;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify(body));
      return false;
    }
  }

  // Warm JWKS cache so the first local JWT verify is not blocked on remote key fetch.
  global.fetch(jwksUrl).catch(() => {});

  return {
    enabled: true,
    authClient,
    productId,
    issuer,
    audience,
    jwksUrl,
    handleAuthRequest,
    authorizeUiRequest,
    verifyAccessToken,
    buildPortalAuthSession,
  };
}

module.exports = {
  createAuthIntegration,
  buildPortalAuthSession,
  resolveAuthServiceOrigin,
  // Exported for unit tests.
  getMeProductIdCandidates,
  normalizeAllowedProductsScope,
};
