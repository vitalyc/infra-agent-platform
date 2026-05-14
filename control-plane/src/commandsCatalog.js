const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const AdmZip = require("adm-zip");

const SAFE_KEY = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const RUNNABLE_EXT = /\.(exe|bat|cmd)$/i;

function isSafePackageKey(key) {
  return SAFE_KEY.test(String(key || ""));
}

function listPackages(commandsDir) {
  const root = String(commandsDir || "").trim();
  if (!root || !fs.existsSync(root)) return [];
  const ents = fs.readdirSync(root, { withFileTypes: true });
  const zipKeys = new Map();
  for (const ent of ents) {
    if (!ent || ent.name.startsWith(".")) continue;
    if (ent.isFile() && ent.name.toLowerCase().endsWith(".zip")) {
      const stem = ent.name.slice(0, -4);
      if (!stem || !isSafePackageKey(stem)) continue;
      zipKeys.set(stem, {
        package_key: stem,
        kind: "zip",
        filename: ent.name,
        path: path.join(root, ent.name),
      });
    }
  }
  const out = Array.from(zipKeys.values());
  for (const ent of ents) {
    if (!ent || ent.name.startsWith(".")) continue;
    if (!ent.isDirectory()) continue;
    if (!isSafePackageKey(ent.name)) continue;
    if (zipKeys.has(ent.name)) continue;
    out.push({
      package_key: ent.name,
      kind: "directory",
      path: path.join(root, ent.name),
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

function sha256File(filePath) {
  const h = crypto.createHash("sha256");
  h.update(fs.readFileSync(filePath));
  return h.digest("hex");
}

function listCommandsInZip(zipPath, packageKey) {
  const zip = new AdmZip(zipPath);
  const out = [];
  for (const entry of zip.getEntries()) {
    if (entry.isDirectory) continue;
    const name = String(entry.entryName || "").replace(/\\/g, "/");
    if (!name || name.includes("/") || name.includes("..")) continue;
    if (!RUNNABLE_EXT.test(name)) continue;
    const stem = name.replace(RUNNABLE_EXT, "");
    if (!stem) continue;
    out.push({
      command_ref: `${packageKey}/${stem}`,
      display_name: `${packageKey}\\${stem}`,
      entry_relative_path: name,
      disruptive: true,
    });
  }
  out.sort((a, b) => a.command_ref.localeCompare(b.command_ref));
  return out;
}

function listCommandsInDirectory(dirPath, packageKey) {
  if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) return [];
  const out = [];
  for (const name of fs.readdirSync(dirPath)) {
    if (name.startsWith(".") || name.includes("/") || name.includes("\\")) continue;
    if (!RUNNABLE_EXT.test(name)) continue;
    const stem = name.replace(RUNNABLE_EXT, "");
    if (!stem) continue;
    out.push({
      command_ref: `${packageKey}/${stem}`,
      display_name: `${packageKey}\\${stem}`,
      entry_relative_path: name,
      disruptive: true,
    });
  }
  out.sort((a, b) => a.command_ref.localeCompare(b.command_ref));
  return out;
}

/**
 * @returns {{ kind: 'zip', commands: object[], zipPath: string, sha256: string, size_bytes: number } | { kind: 'directory', commands: object[] } | null}
 */
function getPackageCommands(commandsDir, packageKey) {
  if (!isSafePackageKey(packageKey)) return null;
  const root = String(commandsDir || "").trim();
  if (!root) return null;
  const zipPath = resolveZipPath(commandsDir, packageKey);
  if (zipPath) {
    const st = fs.statSync(zipPath);
    return {
      kind: "zip",
      zipPath,
      sha256: sha256File(zipPath),
      size_bytes: st.size,
      commands: listCommandsInZip(zipPath, packageKey),
    };
  }
  const dirPath = path.join(root, packageKey);
  if (fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory()) {
    return {
      kind: "directory",
      commands: listCommandsInDirectory(dirPath, packageKey),
    };
  }
  return null;
}

module.exports = {
  listPackages,
  resolveZipPath,
  getPackageCommands,
  sha256File,
  isSafePackageKey,
};
