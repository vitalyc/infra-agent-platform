const fs = require("node:fs");
const path = require("node:path");

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function resolvePath(p) {
  return path.resolve(process.cwd(), p);
}

/**
 * Loads env vars from .env file(s) into process.env.
 *
 * Default behavior:
 * - tries ".env"
 * - if file missing -> does nothing
 *
 * Options:
 * - path: string (single file)
 * - paths: string[] (try files in order; first existing is used)
 * - override: boolean (dotenv override; default false)
 * - required: boolean (if true, throw when none of the provided files exist)
 *
 * Returns:
 * - { loaded: boolean, file?: string, sources: Record<string,string> }
 *
 * `sources` marks which keys were added/changed by dotenv:
 *   { SOME_KEY: "dotenv:/abs/path/.env" }
 */
module.exports = function loadDotenv(options = {}) {
  const override = Boolean(options.override);
  const required = Boolean(options.required);

  let candidates = [];
  if (Array.isArray(options.paths)) candidates = options.paths.filter(isNonEmptyString);
  else if (isNonEmptyString(options.path)) candidates = [options.path];
  else candidates = [".env"];

  const seen = new Set();
  candidates = candidates.filter((p) => {
    const key = String(p).trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  let chosen = null;
  for (const p of candidates) {
    const abs = resolvePath(p);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      chosen = abs;
      break;
    }
  }

  if (!chosen) {
    if (required) {
      throw new Error(
        `Config error: .env file not found. Tried: ${candidates.map(resolvePath).join(", ")}`
      );
    }
    return { loaded: false, sources: {} };
  }

  const before = { ...process.env };

  require("dotenv").config({ path: chosen, override });

  const sources = {};
  const tag = `dotenv:${chosen}`;
  for (const [k, v] of Object.entries(process.env)) {
    if (before[k] != v) sources[k] = tag;
  }

  return { loaded: true, file: chosen, sources };
};
