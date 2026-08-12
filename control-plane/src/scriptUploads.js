/**
 * Script Maker Custom User File staging (tmp) + publish into the commands catalog
 * (platform subdir win|AL2023, or cross-platform root).
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const AdmZip = require("adm-zip");
const {
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  CopyObjectCommand,
  HeadObjectCommand,
} = require("@aws-sdk/client-s3");
const commandsCatalog = require("./commandsCatalog");
const commandsPlatform = require(path.join(__dirname, "..", "..", "lib", "commands-platform.js"));

const SAFE_UPLOAD_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
/** Single-file uploads and zip members scanned as runnables. */
const ALLOWED_EXT = new Set([".bat", ".cmd", ".ps1", ".exe", ".sh", ".bash", ".zip"]);

/** Publish into commands/win or commands/AL2023. */
const PUBLISH_PLATFORM_KEYS = new Set(commandsPlatform.KNOWN_PLATFORMS);
/** Publish into commands/*.zip (visible to both OS when entries match). */
const PUBLISH_CROSS = "cross";

function normalizePrefix(prefix) {
  return String(prefix || "")
    .trim()
    .replace(/^\/+|\/+$/g, "");
}

function joinPrefix(prefix, suffix) {
  const p = normalizePrefix(prefix);
  const s = String(suffix || "").replace(/^\/+/, "");
  return p ? `${p}/${s}` : s;
}

function isSafeUploadId(id) {
  return SAFE_UPLOAD_ID.test(String(id || ""));
}

function isSafePackageKey(key) {
  return commandsCatalog.isSafePackageKey(key);
}

function slugPackageKey(name) {
  const base = String(name || "")
    .trim()
    .replace(/\.[^.]+$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const key = base || `upload-${Date.now().toString(36)}`;
  return isSafePackageKey(key) ? key : `upload-${Date.now().toString(36)}`;
}

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function extOf(filename) {
  const m = String(filename || "")
    .toLowerCase()
    .match(/(\.[a-z0-9]+)$/);
  return m ? m[1] : "";
}

/**
 * Normalize publish destination.
 * @param {string|null|undefined} raw
 * @returns {{ platform: string, catalog_scope: 'platform'|'cross_platform' }}
 */
function normalizePublishTarget(raw) {
  const v = String(raw || "").trim();
  if (!v || v === PUBLISH_CROSS || v === "root" || v === "cross_platform" || v === "*") {
    return { platform: PUBLISH_CROSS, catalog_scope: "cross_platform" };
  }
  if (PUBLISH_PLATFORM_KEYS.has(v)) {
    return { platform: v, catalog_scope: "platform" };
  }
  const err = new Error("invalid_publish_platform");
  err.code = "invalid_publish_platform";
  throw err;
}

function listRunnableEntries(zipBuf, platformKey) {
  if (platformKey) {
    const cmds = commandsCatalog.listCommandsInZipBuffer(zipBuf, "upload", platformKey);
    return cmds.map((c) => ({
      entry_relative_path: c.entry_relative_path,
      display_name: c.display_name || c.entry_relative_path,
    }));
  }
  // Upload-time scan: accept Windows + Linux runnables so .sh custom files work before publish platform is chosen.
  const byPath = new Map();
  for (const pk of commandsPlatform.KNOWN_PLATFORMS) {
    for (const e of listRunnableEntries(zipBuf, pk)) {
      byPath.set(e.entry_relative_path, e);
    }
  }
  return Array.from(byPath.values());
}

function wrapAsZip(filename, body) {
  const name = path.basename(String(filename || "script.bin")).replace(/[\\/]/g, "_");
  if (!name || name.includes("..")) throw new Error("invalid_filename");
  const ext = extOf(name);
  if (!ALLOWED_EXT.has(ext)) throw new Error("unsupported_extension");

  if (ext === ".zip") {
    const entries = listRunnableEntries(body);
    if (!entries.length) throw new Error("zip_has_no_runnables");
    return { zipBuf: body, originalFilename: name, entries };
  }

  const zip = new AdmZip();
  zip.addFile(name, body);
  const zipBuf = zip.toBuffer();
  return {
    zipBuf,
    originalFilename: name,
    entries: [{ entry_relative_path: name, display_name: name }],
  };
}

/**
 * Minimal commands.json for published Script Maker packages.
 * @param {{ packageKey: string, packageVersion?: string|null, entries: Array<{entry_relative_path: string, display_name?: string}>, disruptive?: boolean }} opts
 */
function buildCommandsManifest(opts) {
  const packageKey = String(opts.packageKey || "").trim();
  const packageVersion =
    opts.packageVersion != null && String(opts.packageVersion).trim()
      ? String(opts.packageVersion).trim().slice(0, 128)
      : "1.0.0";
  const disruptive = opts.disruptive !== false;
  const entries = Array.isArray(opts.entries) ? opts.entries : [];
  const commands = entries
    .map((e) => {
      const entry = String(e.entry_relative_path || "")
        .replace(/\\/g, "/")
        .replace(/^\/+/, "");
      if (!entry || entry.includes("..") || entry.includes("/")) return null;
      const stem = entry.replace(/\.[^.]+$/, "") || entry;
      const safeStem = stem.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "run";
      return {
        command_ref: `${packageKey}/${safeStem}`,
        display_name: e.display_name ? String(e.display_name).slice(0, 256) : entry,
        entry_relative: entry,
        disruptive,
      };
    })
    .filter(Boolean);
  if (!commands.length) {
    const err = new Error("zip_has_no_runnables");
    err.code = "zip_has_no_runnables";
    throw err;
  }
  return {
    schema_version: 1,
    package_key: packageKey,
    package_version: packageVersion,
    commands,
  };
}

/**
 * Ensure zip contains commands.json (overwrite if present). Returns new buffer + sha256.
 * @param {Buffer} zipBuf
 * @param {object} manifest
 */
function embedManifestInZip(zipBuf, manifest) {
  const zip = new AdmZip(zipBuf);
  const json = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  const existing = zip.getEntries().find((e) => String(e.entryName || "").replace(/\\/g, "/") === "commands.json");
  if (existing) zip.deleteFile(existing);
  zip.addFile("commands.json", json);
  const out = zip.toBuffer();
  return { zipBuf: out, sha256: sha256Buffer(out), size_bytes: out.length };
}

async function readS3Body(client, bucket, key) {
  const resp = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const chunks = [];
  for await (const chunk of resp.Body) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function metaFromParts(parts) {
  return {
    upload_id: parts.upload_id,
    filename: parts.filename,
    original_filename: parts.original_filename || parts.filename,
    size_bytes: parts.size_bytes,
    sha256: parts.sha256,
    created_at: parts.created_at,
    entries: Array.isArray(parts.entries) ? parts.entries : [],
    published_package_key: parts.published_package_key || null,
  };
}

function catalogDestDisk(commandsRoot, target, packageKey) {
  if (target.catalog_scope === "cross_platform") {
    return path.join(commandsRoot, `${packageKey}.zip`);
  }
  const platformDir = path.join(commandsRoot, target.platform);
  fs.mkdirSync(platformDir, { recursive: true });
  return path.join(platformDir, `${packageKey}.zip`);
}

function catalogDestS3Key(commandsPrefix, target, packageKey) {
  if (target.catalog_scope === "cross_platform") {
    return joinPrefix(commandsPrefix, `${packageKey}.zip`);
  }
  return joinPrefix(commandsPrefix, `${target.platform}/${packageKey}.zip`);
}

function artifactPathTemplate(target, packageKey) {
  if (target.catalog_scope === "cross_platform") {
    return `/api/v1/agents/{agent_id}/command-bundles/${encodeURIComponent(packageKey)}.zip`;
  }
  return `/api/v1/agents/{agent_id}/command-bundles/${encodeURIComponent(target.platform)}/${encodeURIComponent(packageKey)}.zip`;
}

function createDiskScriptUploads({ uploadsDir, commandsDir }) {
  const root = path.resolve(String(uploadsDir || "").trim());
  const commandsRoot = path.resolve(String(commandsDir || "").trim());

  function ensureRoot() {
    fs.mkdirSync(root, { recursive: true });
  }

  function metaPath(id) {
    return path.join(root, `${id}.json`);
  }

  function zipPath(id) {
    return path.join(root, `${id}.zip`);
  }

  function readMeta(id) {
    if (!isSafeUploadId(id)) return null;
    const p = metaPath(id);
    if (!fs.existsSync(p)) return null;
    try {
      return metaFromParts(JSON.parse(fs.readFileSync(p, "utf8")));
    } catch {
      return null;
    }
  }

  return {
    mode: "disk",
    describeRoot() {
      return root;
    },
    async createUpload({ filename, body }) {
      ensureRoot();
      const { zipBuf, originalFilename, entries } = wrapAsZip(filename, body);
      const upload_id = crypto.randomBytes(8).toString("hex");
      const sha256 = sha256Buffer(zipBuf);
      const created_at = new Date().toISOString();
      const meta = {
        upload_id,
        filename: originalFilename,
        original_filename: originalFilename,
        size_bytes: zipBuf.length,
        sha256,
        created_at,
        entries,
        published_package_key: null,
      };
      fs.writeFileSync(zipPath(upload_id), zipBuf);
      fs.writeFileSync(metaPath(upload_id), JSON.stringify(meta, null, 2), "utf8");
      return metaFromParts(meta);
    },
    async listUploads() {
      ensureRoot();
      const out = [];
      for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
        if (!ent.isFile() || !ent.name.endsWith(".json")) continue;
        const id = ent.name.slice(0, -5);
        const meta = readMeta(id);
        if (meta) out.push(meta);
      }
      out.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      return out;
    },
    async getUpload(uploadId) {
      return readMeta(uploadId);
    },
    async readZip(uploadId) {
      if (!isSafeUploadId(uploadId)) return null;
      const zp = zipPath(uploadId);
      const meta = readMeta(uploadId);
      if (!meta || !fs.existsSync(zp)) return null;
      return { buffer: fs.readFileSync(zp), meta };
    },
    async publish({ uploadId, packageKey, overwrite, platform, packageVersion, disruptive }) {
      const meta = readMeta(uploadId);
      if (!meta) {
        const err = new Error("unknown_upload");
        err.code = "unknown_upload";
        throw err;
      }
      const key = String(packageKey || slugPackageKey(meta.filename)).trim();
      if (!isSafePackageKey(key)) {
        const err = new Error("invalid_package_key");
        err.code = "invalid_package_key";
        throw err;
      }
      const target = normalizePublishTarget(platform);
      const dest = catalogDestDisk(commandsRoot, target, key);
      if (fs.existsSync(dest) && !overwrite) {
        const err = new Error("package_exists");
        err.code = "package_exists";
        throw err;
      }
      const rawBuf = fs.readFileSync(zipPath(uploadId));
      const scanPlatform =
        target.catalog_scope === "platform" ? target.platform : null;
      const entries = listRunnableEntries(rawBuf, scanPlatform);
      if (!entries.length) {
        const err = new Error("zip_has_no_runnables");
        err.code = "zip_has_no_runnables";
        throw err;
      }
      const manifest = buildCommandsManifest({
        packageKey: key,
        packageVersion,
        entries,
        disruptive,
      });
      const embedded = embedManifestInZip(rawBuf, manifest);
      fs.writeFileSync(dest, embedded.zipBuf);
      meta.published_package_key = key;
      fs.writeFileSync(metaPath(uploadId), JSON.stringify(meta, null, 2), "utf8");
      try {
        fs.unlinkSync(zipPath(uploadId));
        fs.unlinkSync(metaPath(uploadId));
      } catch {
        // best-effort
      }
      return {
        package_key: key,
        platform: target.platform,
        catalog_scope: target.catalog_scope,
        package_version: manifest.package_version,
        sha256: embedded.sha256,
        size_bytes: embedded.size_bytes,
        entries,
        disruptive: disruptive !== false,
        artifact_path_suffix_template: artifactPathTemplate(target, key),
      };
    },
  };
}

function createS3ScriptUploads({ s3Client, bucket, tmpPrefix, commandsPrefix }) {
  const client = s3Client;
  const bkt = String(bucket || "").trim();
  const tmp = normalizePrefix(tmpPrefix || "tmp/script-uploads");
  const cmds = normalizePrefix(commandsPrefix || "commands");

  function zipKey(id) {
    return joinPrefix(tmp, `${id}.zip`);
  }
  function metaKey(id) {
    return joinPrefix(tmp, `${id}.json`);
  }

  async function readMeta(id) {
    if (!isSafeUploadId(id)) return null;
    try {
      const buf = await readS3Body(client, bkt, metaKey(id));
      return metaFromParts(JSON.parse(buf.toString("utf8")));
    } catch {
      return null;
    }
  }

  return {
    mode: "s3",
    describeRoot() {
      return `s3://${bkt}/${tmp}`;
    },
    async createUpload({ filename, body }) {
      const { zipBuf, originalFilename, entries } = wrapAsZip(filename, body);
      const upload_id = crypto.randomBytes(8).toString("hex");
      const sha256 = sha256Buffer(zipBuf);
      const created_at = new Date().toISOString();
      const meta = {
        upload_id,
        filename: originalFilename,
        original_filename: originalFilename,
        size_bytes: zipBuf.length,
        sha256,
        created_at,
        entries,
        published_package_key: null,
      };
      await client.send(
        new PutObjectCommand({
          Bucket: bkt,
          Key: zipKey(upload_id),
          Body: zipBuf,
          ContentType: "application/zip",
        }),
      );
      await client.send(
        new PutObjectCommand({
          Bucket: bkt,
          Key: metaKey(upload_id),
          Body: Buffer.from(JSON.stringify(meta, null, 2), "utf8"),
          ContentType: "application/json",
        }),
      );
      return metaFromParts(meta);
    },
    async listUploads() {
      const out = [];
      let token;
      do {
        const resp = await client.send(
          new ListObjectsV2Command({
            Bucket: bkt,
            Prefix: tmp ? `${tmp}/` : "",
            ContinuationToken: token,
          }),
        );
        for (const obj of resp.Contents || []) {
          const key = String(obj.Key || "");
          if (!key.endsWith(".json")) continue;
          const base = key.slice(tmp ? tmp.length + 1 : 0);
          const id = base.replace(/\.json$/, "");
          const meta = await readMeta(id);
          if (meta) out.push(meta);
        }
        token = resp.IsTruncated ? resp.NextContinuationToken : undefined;
      } while (token);
      out.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      return out;
    },
    async getUpload(uploadId) {
      return readMeta(uploadId);
    },
    async readZip(uploadId) {
      const meta = await readMeta(uploadId);
      if (!meta) return null;
      try {
        const buffer = await readS3Body(client, bkt, zipKey(uploadId));
        return { buffer, meta };
      } catch {
        return null;
      }
    },
    async publish({ uploadId, packageKey, overwrite, platform, packageVersion, disruptive }) {
      const meta = await readMeta(uploadId);
      if (!meta) {
        const err = new Error("unknown_upload");
        err.code = "unknown_upload";
        throw err;
      }
      const key = String(packageKey || slugPackageKey(meta.filename)).trim();
      if (!isSafePackageKey(key)) {
        const err = new Error("invalid_package_key");
        err.code = "invalid_package_key";
        throw err;
      }
      const target = normalizePublishTarget(platform);
      const dest = catalogDestS3Key(cmds, target, key);
      if (!overwrite) {
        try {
          await client.send(new HeadObjectCommand({ Bucket: bkt, Key: dest }));
          const err = new Error("package_exists");
          err.code = "package_exists";
          throw err;
        } catch (e) {
          if (e && e.code === "package_exists") throw e;
          const status = e && e.$metadata ? Number(e.$metadata.httpStatusCode) : 0;
          const name = e && e.name ? String(e.name) : "";
          if (status !== 404 && name !== "NotFound" && name !== "NoSuchKey") throw e;
        }
      }
      const rawBuf = await readS3Body(client, bkt, zipKey(uploadId));
      const scanPlatform =
        target.catalog_scope === "platform" ? target.platform : null;
      const entries = listRunnableEntries(rawBuf, scanPlatform);
      if (!entries.length) {
        const err = new Error("zip_has_no_runnables");
        err.code = "zip_has_no_runnables";
        throw err;
      }
      const manifest = buildCommandsManifest({
        packageKey: key,
        packageVersion,
        entries,
        disruptive,
      });
      const embedded = embedManifestInZip(rawBuf, manifest);
      await client.send(
        new PutObjectCommand({
          Bucket: bkt,
          Key: dest,
          Body: embedded.zipBuf,
          ContentType: "application/zip",
        }),
      );
      try {
        await client.send(new DeleteObjectCommand({ Bucket: bkt, Key: zipKey(uploadId) }));
        await client.send(new DeleteObjectCommand({ Bucket: bkt, Key: metaKey(uploadId) }));
      } catch {
        // best-effort move
      }
      return {
        package_key: key,
        platform: target.platform,
        catalog_scope: target.catalog_scope,
        package_version: manifest.package_version,
        sha256: embedded.sha256,
        size_bytes: embedded.size_bytes,
        entries,
        disruptive: disruptive !== false,
        artifact_path_suffix_template: artifactPathTemplate(target, key),
      };
    },
  };
}

function createScriptUploadsStore(config, s3Client) {
  const bucket = String(config.CONTROL_PLANE_COMMANDS_S3_BUCKET || "").trim();
  if (bucket && s3Client) {
    return createS3ScriptUploads({
      s3Client,
      bucket,
      tmpPrefix: config.CONTROL_PLANE_SCRIPT_UPLOADS_S3_PREFIX,
      commandsPrefix: config.CONTROL_PLANE_COMMANDS_S3_PREFIX,
    });
  }
  return createDiskScriptUploads({
    uploadsDir: config.CONTROL_PLANE_SCRIPT_UPLOADS_DIR,
    commandsDir: config.CONTROL_PLANE_COMMANDS_DIR,
  });
}

module.exports = {
  createScriptUploadsStore,
  createDiskScriptUploads,
  createS3ScriptUploads,
  wrapAsZip,
  slugPackageKey,
  isSafeUploadId,
  ALLOWED_EXT,
  normalizePublishTarget,
  buildCommandsManifest,
  embedManifestInZip,
  PUBLISH_CROSS,
};
