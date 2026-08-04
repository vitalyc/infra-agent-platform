/**
 * Script Maker Custom User File staging (tmp) + publish into commands/win catalog.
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
const ALLOWED_EXT = new Set([".bat", ".cmd", ".ps1", ".exe", ".zip"]);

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

function listRunnableEntries(zipBuf, platformKey = commandsPlatform.PLATFORM_WIN) {
  const cmds = commandsCatalog.listCommandsInZipBuffer(zipBuf, "upload", platformKey);
  return cmds.map((c) => ({
    entry_relative_path: c.entry_relative_path,
    display_name: c.display_name || c.entry_relative_path,
  }));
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

function createDiskScriptUploads({ uploadsDir, commandsDir, publishPlatform }) {
  const root = path.resolve(String(uploadsDir || "").trim());
  const commandsRoot = path.resolve(String(commandsDir || "").trim());
  const platform = String(publishPlatform || commandsPlatform.PLATFORM_WIN).trim() || commandsPlatform.PLATFORM_WIN;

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
    async publish({ uploadId, packageKey, overwrite }) {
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
      const platformDir = path.join(commandsRoot, platform);
      fs.mkdirSync(platformDir, { recursive: true });
      const dest = path.join(platformDir, `${key}.zip`);
      if (fs.existsSync(dest) && !overwrite) {
        const err = new Error("package_exists");
        err.code = "package_exists";
        throw err;
      }
      const buf = fs.readFileSync(zipPath(uploadId));
      fs.writeFileSync(dest, buf);
      meta.published_package_key = key;
      fs.writeFileSync(metaPath(uploadId), JSON.stringify(meta, null, 2), "utf8");
      // Move semantics: remove staging zip+meta after successful publish.
      try {
        fs.unlinkSync(zipPath(uploadId));
        fs.unlinkSync(metaPath(uploadId));
      } catch {
        // best-effort
      }
      return {
        package_key: key,
        platform,
        sha256: meta.sha256,
        size_bytes: meta.size_bytes,
        entries: meta.entries,
        catalog_scope: "platform",
      };
    },
  };
}

function createS3ScriptUploads({ s3Client, bucket, tmpPrefix, commandsPrefix, publishPlatform }) {
  const client = s3Client;
  const bkt = String(bucket || "").trim();
  const tmp = normalizePrefix(tmpPrefix || "tmp/script-uploads");
  const cmds = normalizePrefix(commandsPrefix || "commands");
  const platform = String(publishPlatform || commandsPlatform.PLATFORM_WIN).trim() || commandsPlatform.PLATFORM_WIN;

  function zipKey(id) {
    return joinPrefix(tmp, `${id}.zip`);
  }
  function metaKey(id) {
    return joinPrefix(tmp, `${id}.json`);
  }
  function catalogKey(packageKey) {
    return joinPrefix(cmds, `${platform}/${packageKey}.zip`);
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
    async publish({ uploadId, packageKey, overwrite }) {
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
      const dest = catalogKey(key);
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
      await client.send(
        new CopyObjectCommand({
          Bucket: bkt,
          CopySource: encodeURIComponent(`${bkt}/${zipKey(uploadId)}`).replace(/%2F/g, "/"),
          Key: dest,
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
        platform,
        sha256: meta.sha256,
        size_bytes: meta.size_bytes,
        entries: meta.entries,
        catalog_scope: "platform",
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
      publishPlatform: commandsPlatform.PLATFORM_WIN,
    });
  }
  return createDiskScriptUploads({
    uploadsDir: config.CONTROL_PLANE_SCRIPT_UPLOADS_DIR,
    commandsDir: config.CONTROL_PLANE_COMMANDS_DIR,
    publishPlatform: commandsPlatform.PLATFORM_WIN,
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
};
