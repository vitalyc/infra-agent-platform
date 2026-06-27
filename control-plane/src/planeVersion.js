const fs = require("fs");
const path = require("path");

let cached = null;

function readReleaseVersion(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const version = data && data.version != null ? String(data.version).trim() : "";
    return version || null;
  } catch {
    return null;
  }
}

function readPackageVersion(filePath) {
  try {
    // eslint-disable-next-line import/no-dynamic-require, global-require
    const pkg = require(filePath);
    const version = pkg && pkg.version != null ? String(pkg.version).trim() : "";
    return version || null;
  } catch {
    return null;
  }
}

/** Deployed release version (release.json) or control-plane package version (local dev). */
function getPlaneVersion() {
  if (cached) return cached;

  const fromRelease =
    readReleaseVersion(path.join(__dirname, "..", "..", "release.json")) ||
    readReleaseVersion(path.join(__dirname, "..", "release.json"));

  cached = fromRelease || readPackageVersion(path.join(__dirname, "..", "package.json")) || "unknown";
  return cached;
}

module.exports = { getPlaneVersion };
