const fs = require("node:fs");

/** App `register` payload stores nested fields under `meta.meta`. */
function nestedAppMeta(registerMeta) {
  if (!registerMeta || typeof registerMeta !== "object") return {};
  if (registerMeta.meta && typeof registerMeta.meta === "object") return registerMeta.meta;
  return {};
}

function cognitoPoolsFileCandidates(registerMeta, appMeta) {
  const paths = new Set();
  if (Array.isArray(registerMeta?.config_files)) {
    for (const f of registerMeta.config_files) {
      const p = String(f || "").trim();
      if (p) paths.add(p);
    }
  }
  const fromSafe = appMeta?.safe_config?.COGNITO_POOLS_FILE;
  if (fromSafe != null && String(fromSafe).trim()) paths.add(String(fromSafe).trim());
  return Array.from(paths).filter((p) => /cognito-pools\.json$/i.test(p));
}

function readCognitoPoolsFile(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  const data = JSON.parse(raw);
  if (!Array.isArray(data)) throw new Error("cognito-pools.json must be a JSON array");
  return data;
}

/**
 * Resolve cognito pool metadata for control-plane heartbeat.
 * Prefer app registration meta; fall back to reading cognito-pools.json from declared config paths.
 */
function resolveCognitoPools(registerMeta) {
  const appMeta = nestedAppMeta(registerMeta);
  if (Array.isArray(appMeta.cognito_pools)) {
    return {
      cognito_pools: appMeta.cognito_pools,
      cognito_pools_error: appMeta.cognito_pools_error || null,
    };
  }
  for (const filePath of cognitoPoolsFileCandidates(registerMeta, appMeta)) {
    try {
      return { cognito_pools: readCognitoPoolsFile(filePath), cognito_pools_error: null };
    } catch (err) {
      return {
        cognito_pools: null,
        cognito_pools_error: err?.message || String(err),
      };
    }
  }
  const err = appMeta.cognito_pools_error != null ? String(appMeta.cognito_pools_error).trim() : "";
  return { cognito_pools: null, cognito_pools_error: err || null };
}

function resolveSafeConfig(registerMeta) {
  const appMeta = nestedAppMeta(registerMeta);
  if (appMeta.safe_config && typeof appMeta.safe_config === "object") return appMeta.safe_config;
  if (registerMeta?.safe_config && typeof registerMeta.safe_config === "object") return registerMeta.safe_config;
  return {};
}

module.exports = {
  nestedAppMeta,
  resolveCognitoPools,
  resolveSafeConfig,
};
