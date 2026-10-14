const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const AdmZip = require("adm-zip");
const commandsPlatform = require(path.join(__dirname, "..", "..", "lib", "commands-platform.js"));
const packagesTags = require("./packagesTags");

const SAFE_KEY = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

function runnableExtPattern(platformKey) {
  const exts = commandsPlatform.runnableExtensions(platformKey);
  return new RegExp(`\\.(${exts.map((e) => e.replace(/^\./, "")).join("|")})$`, "i");
}

function isSafePackageKey(key) {
  return SAFE_KEY.test(String(key || ""));
}

/**
 * Zip files in a directory (optionally skip AL2023/win subfolders when scanning catalog root).
 */
function listZipPackagesInDir(dir, opts) {
  const root = String(dir || "").trim();
  const skipPlatformSubdirs = Boolean(opts && opts.skipPlatformSubdirs);
  if (!root || !fs.existsSync(root)) return [];
  const out = [];
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    if (!ent || ent.name.startsWith(".")) continue;
    if (ent.isDirectory()) {
      if (skipPlatformSubdirs && commandsPlatform.isPlatformSubdirName(ent.name)) continue;
      if (!skipPlatformSubdirs && isSafePackageKey(ent.name)) {
        out.push({
          package_key: ent.name,
          kind: "directory",
          path: path.join(root, ent.name),
          catalog_scope: opts.catalog_scope || "platform",
        });
      }
      continue;
    }
    if (!ent.isFile() || !ent.name.toLowerCase().endsWith(".zip")) continue;
    const stem = ent.name.slice(0, -4);
    if (!stem || !isSafePackageKey(stem)) continue;
    out.push({
      package_key: stem,
      kind: "zip",
      filename: ent.name,
      path: path.join(root, ent.name),
      catalog_scope: opts.catalog_scope || "platform",
    });
  }
  out.sort((a, b) => String(a.package_key).localeCompare(String(b.package_key)));
  return out;
}

function resolveZipPath(commandsDir, packageKey) {
  if (!isSafePackageKey(packageKey)) return null;
  const root = String(commandsDir || "").trim();
  if (!root) return null;
  const zipPath = path.join(root, `${packageKey}.zip`);
  if (!fs.existsSync(zipPath) || !fs.statSync(zipPath).isFile()) return null;
  return zipPath;
}

/**
 * Find package zip: platform subdir first, then cross-platform root.
 */
function resolvePackageZipPath(commandsRoot, packageKey, platformKey) {
  const root = String(commandsRoot || "").trim();
  if (!root || !isSafePackageKey(packageKey)) return null;
  const platform = String(platformKey || "").trim();
  if (platform) {
    const platformDir = commandsPlatform.resolvePlatformDir(root, platform);
    if (platformDir !== root) {
      const inPlatform = resolveZipPath(platformDir, packageKey);
      if (inPlatform) {
        return { zipPath: inPlatform, catalog_scope: "platform", commands_dir: platformDir };
      }
    }
  }
  const inRoot = resolveZipPath(root, packageKey);
  if (!inRoot) return null;
  const cmds = listCommandsInZip(inRoot, packageKey, platformKey);
  if (!cmds.length) return null;
  return { zipPath: inRoot, catalog_scope: "cross_platform", commands_dir: root };
}

function sha256File(filePath) {
  const h = crypto.createHash("sha256");
  h.update(fs.readFileSync(filePath));
  return h.digest("hex");
}

function filterCommandsForPlatform(commands, platformKey) {
  if (!platformKey) return commands;
  return commands.filter((c) => commandsPlatform.entryMatchesPlatform(c.entry_relative_path, platformKey));
}

function readManifestMeta(zip, packageKey) {
  const ent = zip.getEntry("commands.json");
  if (!ent || ent.isDirectory) return null;
  let manifest;
  try {
    manifest = JSON.parse(zip.readAsText(ent, "utf8"));
  } catch {
    return null;
  }
  if (!manifest || manifest.schema_version !== 1) return null;
  if (String(manifest.package_key || "") !== packageKey) return null;
  const package_version = String(manifest.package_version || "").trim() || null;
  return { manifest, package_version, ...operatorMetaFromManifest(manifest, packageKey) };
}

function operatorMetaFromManifest(manifest, packageKey) {
  return packagesTags.withEffectiveOperatorFields({
    package_key: packageKey,
    display_name: manifest && manifest.display_name,
    description: manifest && manifest.description,
    tags: manifest && manifest.tags,
  });
}

function operatorMetaFromZip(zip, packageKey) {
  const meta = readManifestMeta(zip, packageKey);
  if (!meta) return packagesTags.withEffectiveOperatorFields({ package_key: packageKey });
  return {
    display_name: meta.display_name,
    description: meta.description,
    tags: meta.tags,
  };
}

function operatorMetaFromZipBuffer(buf, packageKey) {
  return operatorMetaFromZip(new AdmZip(buf), packageKey);
}

function packageVersionFromZipArchive(zip, packageKey) {
  const meta = readManifestMeta(zip, packageKey);
  return meta ? meta.package_version : null;
}

function packageVersionFromZipBuffer(buf, packageKey) {
  return packageVersionFromZipArchive(new AdmZip(buf), packageKey);
}

function listCommandsFromManifest(zip, packageKey, platformKey) {
  const meta = readManifestMeta(zip, packageKey);
  if (!meta || !Array.isArray(meta.manifest.commands) || meta.manifest.commands.length === 0) return null;
  const out = [];
  for (const cmd of meta.manifest.commands) {
    if (!cmd || !cmd.command_ref || !cmd.entry_relative) continue;
    const rel = String(cmd.entry_relative).replace(/\\/g, "/");
    if (rel.includes("..") || rel.startsWith("/")) continue;
    if (platformKey && !commandsPlatform.entryMatchesPlatform(rel, platformKey)) continue;
    out.push({
      command_ref: String(cmd.command_ref),
      display_name: cmd.display_name ? String(cmd.display_name) : String(cmd.command_ref),
      approval_title: cmd.approval_title ? String(cmd.approval_title) : null,
      approval_description: cmd.approval_description ? String(cmd.approval_description) : null,
      entry_relative_path: rel,
      disruptive: cmd.disruptive !== false,
    });
  }
  return out.length ? out.sort((a, b) => a.command_ref.localeCompare(b.command_ref)) : null;
}

function listCommandsInZip(zipPath, packageKey, platformKey) {
  return listCommandsInZipArchive(new AdmZip(zipPath), packageKey, platformKey);
}

function listCommandsInZipArchive(zip, packageKey, platformKey) {
  const fromManifest = listCommandsFromManifest(zip, packageKey, platformKey);
  if (fromManifest) return fromManifest;
  const extRe = runnableExtPattern(platformKey);
  const sep = platformKey === commandsPlatform.PLATFORM_WIN ? "\\" : "/";
  const out = [];
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = String(entry.entryName || "").replace(/\\/g, "/");
    if (!name || name.includes("/") || name.includes("..")) continue;
    if (!extRe.test(name)) continue;
    const stem = name.replace(extRe, "");
    if (!stem) continue;
    out.push({
      command_ref: `${packageKey}/${stem}`,
      display_name: `${packageKey}${sep}${stem}`,
      entry_relative_path: name,
      disruptive: true,
    });
  }
  out.sort((a, b) => a.command_ref.localeCompare(b.command_ref));
  return out;
}

function listCommandsInZipBuffer(buf, packageKey, platformKey) {
  return listCommandsInZipArchive(new AdmZip(buf), packageKey, platformKey);
}

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function listCommandsInDirectory(dirPath, packageKey, platformKey) {
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) return [];
  const extRe = runnableExtPattern(platformKey);
  const sep = platformKey === commandsPlatform.PLATFORM_WIN ? "\\" : "/";
  const out = [];
  for (const name of fs.readdirSync(dirPath)) {
    if (name.startsWith(".") || name.includes("/") || name.includes("\\")) continue;
    if (!extRe.test(name)) continue;
    const stem = name.replace(extRe, "");
    if (!stem) continue;
    out.push({
      command_ref: `${packageKey}/${stem}`,
      display_name: `${packageKey}${sep}${stem}`,
      entry_relative_path: name,
      disruptive: true,
    });
  }
  out.sort((a, b) => a.command_ref.localeCompare(b.command_ref));
  return out;
}

/**
 * Cross-platform packages at catalog root: listed for Linux and Windows when the zip has install scripts for that OS.
 */
function listCrossPlatformPackages(commandsRoot, platformKey) {
  const root = String(commandsRoot || "").trim();
  const zips = listZipPackagesInDir(root, { skipPlatformSubdirs: true, catalog_scope: "cross_platform" });
  const out = [];
  for (const pkg of zips) {
    if (pkg.kind !== "zip") continue;
    const zip = new AdmZip(pkg.path);
    const cmds = listCommandsInZipArchive(zip, pkg.package_key, platformKey);
    if (!cmds.length) continue;
    out.push({
      ...pkg,
      platform: platformKey || null,
      package_version: packageVersionFromZipArchive(zip, pkg.package_key),
      install_entries: cmds.map((c) => c.entry_relative_path),
      ...operatorMetaFromZip(zip, pkg.package_key),
    });
  }
  return out;
}

/**
 * All packages visible for a host platform: cross-platform root zips + platform-only subfolder zips.
 */
function listPackagesForPlatform(commandsRoot, platformKey) {
  const byKey = new Map();
  for (const pkg of listCrossPlatformPackages(commandsRoot, platformKey)) {
    byKey.set(pkg.package_key, pkg);
  }
  if (platformKey) {
    const platformDir = commandsPlatform.resolvePlatformDir(commandsRoot, platformKey);
    if (platformDir !== path.resolve(commandsRoot)) {
      for (const pkg of listZipPackagesInDir(platformDir, { catalog_scope: "platform" })) {
        if (pkg.kind !== "zip") {
          byKey.set(pkg.package_key, {
            ...pkg,
            platform: platformKey,
            ...packagesTags.withEffectiveOperatorFields(pkg),
          });
          continue;
        }
        const zip = new AdmZip(pkg.path);
        const cmds = listCommandsInZipArchive(zip, pkg.package_key, platformKey);
        if (!cmds.length) continue;
        byKey.set(pkg.package_key, {
          ...pkg,
          platform: platformKey,
          package_version: packageVersionFromZipArchive(zip, pkg.package_key),
          install_entries: cmds.map((c) => c.entry_relative_path),
          ...operatorMetaFromZip(zip, pkg.package_key),
        });
      }
    }
  }
  return Array.from(byKey.values()).sort((a, b) => String(a.package_key).localeCompare(String(b.package_key)));
}

function getPackageCommands(commandsRoot, packageKey, platformKey) {
  if (!isSafePackageKey(packageKey)) return null;
  const resolved = resolvePackageZipPath(commandsRoot, packageKey, platformKey);
  if (resolved) {
    const st = fs.statSync(resolved.zipPath);
    const zip = new AdmZip(resolved.zipPath);
    const commands = listCommandsInZipArchive(zip, packageKey, platformKey);
    return {
      kind: "zip",
      zipPath: resolved.zipPath,
      catalog_scope: resolved.catalog_scope,
      commands_dir: resolved.commands_dir,
      sha256: sha256File(resolved.zipPath),
      size_bytes: st.size,
      platform: platformKey || null,
      package_version: packageVersionFromZipArchive(zip, packageKey),
      commands,
      ...operatorMetaFromZip(zip, packageKey),
    };
  }
  const platformDir = platformKey
    ? commandsPlatform.resolvePlatformDir(commandsRoot, platformKey)
    : commandsRoot;
  const dirPath = path.join(platformDir, packageKey);
  if (fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory()) {
    const cmds = listCommandsInDirectory(dirPath, packageKey, platformKey);
    if (!cmds.length) return null;
    return {
      kind: "directory",
      catalog_scope: "platform",
      platform: platformKey || null,
      commands: cmds,
      ...packagesTags.withEffectiveOperatorFields({ package_key: packageKey }),
    };
  }
  return null;
}

/** @deprecated use listPackagesForPlatform */
function listPackages(commandsDir, platformKey) {
  return listZipPackagesInDir(commandsDir, {
    skipPlatformSubdirs: false,
    catalog_scope: platformKey ? "platform" : "cross_platform",
  });
}

module.exports = {
  listPackages,
  listPackagesForPlatform,
  listCrossPlatformPackages,
  resolveZipPath,
  resolvePackageZipPath,
  getPackageCommands,
  sha256File,
  sha256Buffer,
  listCommandsInZip,
  listCommandsInZipBuffer,
  listCommandsInZipArchive,
  packageVersionFromZipBuffer,
  operatorMetaFromZip,
  operatorMetaFromZipBuffer,
  operatorMetaFromManifest,
  isSafePackageKey,
  filterCommandsForPlatform,
};
