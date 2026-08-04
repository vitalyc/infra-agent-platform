/**
 * Live listing + per-object proxy of Installator version folders from
 * s3://installator-data/versions/{name}/ (flat files: InjectoSetup.exe, patches, …).
 */
const { ListObjectsV2Command, GetObjectCommand } = require("@aws-sdk/client-s3");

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

/** Flat object basename inside a version folder. */
function isSafeObjectBasename(name) {
  const s = String(name || "").trim();
  if (!s || s.length > 260) return false;
  if (s.includes("..") || s.includes("/") || s.includes("\\") || s.includes("\0")) return false;
  return true;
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
      isSafeObjectBasename,
      async listVersions() {
        throw new Error("installator_versions_not_configured");
      },
      async listVersionFiles() {
        throw new Error("installator_versions_not_configured");
      },
      async getVersionManifest() {
        throw new Error("installator_versions_not_configured");
      },
      async openVersionObject() {
        throw new Error("installator_versions_not_configured");
      },
    };
  }

  let versionsCache = null;
  let versionsPromise = null;
  /** version -> { scannedAt, files: string[], objects: { key, basename, etag, size }[] } */
  const filesCache = new Map();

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

  async function getVersionManifest(version) {
    const listing = await listVersionObjects(version, { force: true });
    if (!listing.objects.length) {
      const err = new Error("version_empty");
      err.code = "version_empty";
      throw err;
    }
    return {
      kind: "s3_tree",
      source: "installator_version",
      name: version,
      file_count: listing.objects.length,
      source_uri: s3Uri(),
      files: listing.objects.map((o) => ({
        name: o.basename,
        size_bytes: o.size,
        etag: o.etag || null,
        last_modified: o.last_modified,
      })),
      manifest_path_suffix_template: `/api/v1/agents/{agent_id}/installator/versions/${encodeURIComponent(version)}/manifest`,
      object_path_suffix_template: `/api/v1/agents/{agent_id}/installator/versions/${encodeURIComponent(version)}/objects/{file}`,
    };
  }

  async function openVersionObject(version, fileName) {
    if (!isSafeVersionName(version)) throw new Error("invalid_version");
    if (!isSafeObjectBasename(fileName)) throw new Error("invalid_object");
    const listing = await listVersionObjects(version);
    const hit = listing.objects.find((o) => o.basename === fileName);
    if (!hit) {
      const err = new Error("object_not_found");
      err.code = "object_not_found";
      throw err;
    }
    const resp = await s3Client.send(new GetObjectCommand({ Bucket: bucket, Key: hit.key }));
    return {
      basename: hit.basename,
      key: hit.key,
      size_bytes: hit.size,
      etag: hit.etag || null,
      contentType: resp.ContentType || "application/octet-stream",
      contentLength: resp.ContentLength != null ? Number(resp.ContentLength) : hit.size,
      body: resp.Body,
    };
  }

  return {
    enabled: true,
    bucket,
    prefix: rootPrefix,
    s3Uri,
    isSafeVersionName,
    isSafeObjectBasename,
    listVersions,
    listVersionFiles,
    getVersionManifest,
    openVersionObject,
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
  isSafeObjectBasename,
  isPatchExeCandidate,
};
