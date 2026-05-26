const fs = require("fs");
const path = require("path");

/** Subdirectory names for OS-only packages under CONTROL_PLANE_COMMANDS_DIR */
const PLATFORM_WIN = "win";
const PLATFORM_LINUX_AL2023 = "AL2023";

const KNOWN_PLATFORMS = [PLATFORM_WIN, PLATFORM_LINUX_AL2023];

/**
 * @returns {{ commands_platform: string, os_family: 'windows'|'linux', os: string, arch: string, hostname: string }}
 */
function detectLocalHostCommandsPlatform() {
  const os = process.platform;
  const arch = process.arch;
  const hostname = require("os").hostname();
  if (os === "win32") {
    return {
      commands_platform: PLATFORM_WIN,
      os_family: "windows",
      os,
      arch,
      hostname,
    };
  }
  return {
    commands_platform: detectLinuxPlatformDir(),
    os_family: "linux",
    os,
    arch,
    hostname,
  };
}

function detectLinuxPlatformDir() {
  try {
    const text = fs.readFileSync("/etc/os-release", "utf8");
    if (/amazon\s+linux\s+2023/i.test(text) || /VERSION_ID="2023"/i.test(text)) {
      return PLATFORM_LINUX_AL2023;
    }
  } catch (_) {
    // not Linux or unreadable
  }
  return PLATFORM_LINUX_AL2023;
}

function platformFromHostFacts(hostFacts) {
  if (!hostFacts || typeof hostFacts !== "object") return null;
  const explicit = String(hostFacts.commands_platform || "").trim();
  if (explicit && isSafePlatformKey(explicit)) return explicit;
  const os = String(hostFacts.os || "").trim().toLowerCase();
  if (os === "win32" || os === "windows") return PLATFORM_WIN;
  if (os === "linux" || os === "darwin") return PLATFORM_LINUX_AL2023;
  const family = String(hostFacts.os_family || "").trim().toLowerCase();
  if (family === "windows") return PLATFORM_WIN;
  if (family === "linux") return PLATFORM_LINUX_AL2023;
  return null;
}

function isSafePlatformKey(key) {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(String(key || ""));
}

function isPlatformSubdirName(name) {
  return KNOWN_PLATFORMS.includes(String(name || ""));
}

function listAvailablePlatforms(commandsRoot) {
  const root = String(commandsRoot || "").trim();
  if (!root || !fs.existsSync(root)) return [];
  const found = new Set();
  try {
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
      if (isSafePlatformKey(ent.name) && isPlatformSubdirName(ent.name)) found.add(ent.name);
    }
  } catch (_) {
    return [];
  }
  const ordered = KNOWN_PLATFORMS.filter((p) => found.has(p));
  for (const p of found) {
    if (!ordered.includes(p)) ordered.push(p);
  }
  return ordered;
}

function resolvePlatformDir(commandsRoot, platformKey) {
  const root = String(commandsRoot || "").trim();
  if (!root) return root;
  const key = String(platformKey || "").trim();
  if (!key) return root;
  const sub = path.join(root, key);
  if (fs.existsSync(sub) && fs.statSync(sub).isDirectory()) {
    return sub;
  }
  return root;
}

/** Install script extensions scanned inside cross-platform zips at catalog root. */
function runnableExtensions(platformKey) {
  const key = String(platformKey || "").trim();
  if (key === PLATFORM_WIN) return [".exe", ".bat", ".cmd", ".ps1"];
  if (key === PLATFORM_LINUX_AL2023) return [".sh", ".bash"];
  if (process.platform === "win32") return [".exe", ".bat", ".cmd", ".ps1"];
  return [".sh", ".bash", ".exe", ".bat", ".cmd", ".ps1"];
}

function entryMatchesPlatform(entryRelative, platformKey) {
  const rel = String(entryRelative || "").replace(/\\/g, "/");
  const dot = rel.lastIndexOf(".");
  const ext = dot >= 0 ? rel.slice(dot).toLowerCase() : "";
  const exts = runnableExtensions(platformKey);
  return exts.includes(ext);
}

function entryKindForPath(relativePath, platformKey) {
  const rel = String(relativePath || "").replace(/\\/g, "/");
  const dot = rel.lastIndexOf(".");
  const ext = dot >= 0 ? rel.slice(dot).toLowerCase() : "";
  if (ext === ".bat" || ext === ".cmd") return "bat_cmd";
  if (ext === ".ps1") return "powershell";
  if (ext === ".exe") return "exe";
  if (ext === ".sh" || ext === ".bash") return "shell";
  return "exe";
}

module.exports = {
  PLATFORM_WIN,
  PLATFORM_LINUX_AL2023,
  KNOWN_PLATFORMS,
  detectLocalHostCommandsPlatform,
  detectLinuxPlatformDir,
  platformFromHostFacts,
  isSafePlatformKey,
  isPlatformSubdirName,
  listAvailablePlatforms,
  resolvePlatformDir,
  runnableExtensions,
  entryMatchesPlatform,
  entryKindForPath,
};
