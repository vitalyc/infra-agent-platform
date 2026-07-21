/**
 * Live listing + on-demand zip of Installator version folders from
 * s3://installator-data/versions/{name}/ (flat files: InjectoSetup.exe, patches, …).
 */
const crypto = require("crypto");
const { ListObjectsV2Command, GetObjectCommand } = require("@aws-sdk/client-s3");
const AdmZip = require("adm-zip");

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

/** Block path traversal; allow spaces and common version folder chars. */
function isSafeVersionName(name) {
  const s = String(name || "").trim();
  if (!s || s.length > 200) return false;
  if (s.includes("..") || s.includes("/") || s.includes("\\") || s.includes("\0")) return false;
  return true;
}

async function readS3Body(client, bucket, key) {
  const resp = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const chunks = [];
  for await (const chunk of resp.Body) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/**
 * @param {{ s3Client: import("@aws-sdk/client-s3").S3Client, bucket: string, prefix?: string, cacheMs?: number }} opts
 */
function createInstallatorVersionsStore(opts) {
  const s3Client = opts.s3Client;
  const bucket = String(opts.bucket || "").trim();
  const rootPrefix = normalizePrefix(opts.prefix || "versions");
  const ttlMs = Math.max(5_000, Number(opts.cacheMs) || 45_000);

  if (!bucket || !s3Client) {
    return {
      enabled: false,
      isSafeVersionName,
      async listVersions() {
        throw new Error("installator_versions_not_configured");
      },
      async listVersionFiles() {
        throw new Error("installator_versions_not_configured");
      },
      async getVersionArtifactMeta() {
        throw new Error("installator_versions_not_configured");
      },
      async readVersionZip() {
        throw new Error("installator_versions_not_configured");
      },
    };
  }

  let versionsCache = null;
  let versionsPromise = null;
  /** version -> { scannedAt, files: string[], objects: { key, basename, etag, size }[] } */
  const filesCache = new Map();
  /** version#fingerprint -> { buffer, sha256, size_bytes, scannedAt } */
  const zipCache = new Map();

  function s3Uri() {
    return `s3://${bucket}/${rootPrefix}`;
  }

  function versionPrefix(version) {
    return `${joinPrefix(rootPrefix, version)}/`;
  }

  async function listVersions({ force = false } = {}) {
    const now = Date.now();
    if (!force && versionsCache && now - versionsCache.scannedAt < ttlMs) {
      return versionsCache.versions;
    }
    if (!versionsPromise) {
      versionsPromise = (async () => {
        const listPrefix = rootPrefix ? `${rootPrefix}/` : "";
        const names = new Set();
        let token;
        do {
          const resp = await s3Client.send(
            new ListObjectsV2Command({
              Bucket: bucket,
              Prefix: listPrefix,
              Delimiter: "/",
              ContinuationToken: token,
            }),
          );
          for (const cp of resp.CommonPrefixes || []) {
            const pref = String(cp.Prefix || "");
            if (!pref.startsWith(listPrefix)) continue;
            const folder = pref.slice(listPrefix.length).replace(/\/+$/, "");
            if (folder && isSafeVersionName(folder)) names.add(folder);
          }
          token = resp.NextContinuationToken;
        } while (token);
        const versions = [...names].sort((a, b) => a.localeCompare(b));
        versionsCache = { scannedAt: Date.now(), versions };
        versionsPromise = null;
        return versions;
      })().catch((err) => {
        versionsPromise = null;
        throw err;
      });
    }
    return versionsPromise;
  }

  async function listVersionObjects(version, { force = false } = {}) {
    if (!isSafeVersionName(version)) throw new Error("invalid_version");
    const now = Date.now();
    const cached = filesCache.get(version);
    if (!force && cached && now - cached.scannedAt < ttlMs) return cached;

    const pref = versionPrefix(version);
    const objects = [];
    let token;
    do {
      const resp = await s3Client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: pref,
          ContinuationToken: token,
        }),
      );
      for (const obj of resp.Contents || []) {
        const key = String(obj.Key || "");
        if (!key || key.endsWith("/")) continue;
        if (!key.startsWith(pref)) continue;
        const rel = key.slice(pref.length);
        if (!rel || rel.includes("/")) continue; // flat folder only (legacy layout)
        objects.push({
          key,
          basename: rel,
          etag: obj.ETag ? String(obj.ETag).replace(/"/g, "") : "",
          size: obj.Size != null ? Number(obj.Size) : 0,
          last_modified: obj.LastModified ? obj.LastModified.toISOString() : null,
        });
      }
      token = resp.NextContinuationToken;
    } while (token);

    objects.sort((a, b) => a.basename.localeCompare(b.basename));
    const entry = {
      scannedAt: Date.now(),
      files: objects.map((o) => o.basename),
      objects,
      fingerprint: objects.map((o) => `${o.basename}:${o.etag}:${o.size}`).join("|"),
    };
    filesCache.set(version, entry);
    if (filesCache.size > 80) {
      const keys = [...filesCache.keys()];
      for (let i = 0; i < keys.length - 60; i++) filesCache.delete(keys[i]);
    }
    return entry;
  }

  async function listVersionFiles(version, opts) {
    const entry = await listVersionObjects(version, opts);
    return entry.files;
  }

  async function buildVersionZip(version) {
    const listing = await listVersionObjects(version);
    if (!listing.objects.length) {
      const err = new Error("version_empty");
      err.code = "version_empty";
      throw err;
    }
    const cacheKey = `${version}#${listing.fingerprint}`;
    const cached = zipCache.get(cacheKey);
    if (cached && Date.now() - cached.scannedAt < ttlMs) return cached;

    const zip = new AdmZip();
    for (const obj of listing.objects) {
      const buf = await readS3Body(s3Client, bucket, obj.key);
      zip.addFile(obj.basename, buf);
    }
    const buffer = zip.toBuffer();
    const meta = {
      buffer,
      sha256: sha256Buffer(buffer),
      size_bytes: buffer.length,
      scannedAt: Date.now(),
      fingerprint: listing.fingerprint,
      file_count: listing.objects.length,
    };
    zipCache.set(cacheKey, meta);
    if (zipCache.size > 40) {
      const keys = [...zipCache.keys()];
      for (let i = 0; i < keys.length - 30; i++) zipCache.delete(keys[i]);
    }
    return meta;
  }

  async function getVersionArtifactMeta(version) {
    const zip = await buildVersionZip(version);
    return {
      version,
      kind: "zip",
      sha256: zip.sha256,
      size_bytes: zip.size_bytes,
      file_count: zip.file_count,
      source: s3Uri(),
      artifact_path_suffix_template: `/api/v1/agents/{agent_id}/installator/versions/${encodeURIComponent(version)}/bundle.zip`,
    };
  }

  async function readVersionZip(version) {
    return buildVersionZip(version);
  }

  return {
    enabled: true,
    bucket,
    prefix: rootPrefix,
    s3Uri,
    isSafeVersionName,
    listVersions,
    listVersionFiles,
    getVersionArtifactMeta,
    readVersionZip,
  };
}

/** Legacy C# Patch combo filter. */
function isPatchExeCandidate(fileName) {
  const name = String(fileName || "");
  if (!name || name.includes("InjectoSetup") || name.includes(".txt")) return false;
  return name.toLowerCase().endsWith(".exe");
}

module.exports = {
  createInstallatorVersionsStore,
  isSafeVersionName,
  isPatchExeCandidate,
};
