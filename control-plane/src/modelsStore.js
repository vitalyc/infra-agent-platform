/**
 * Live listing + per-object proxy of model trees from
 * s3://tgi-prod-models/models/{name}/ (flat files under each folder).
 */
const { ListObjectsV2Command, GetObjectCommand } = require("@aws-sdk/client-s3");
const { isSafeVersionName, isSafeObjectBasename } = require("./installatorVersionsStore");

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

const isSafeModelName = isSafeVersionName;

/**
 * @param {{ s3Client: import("@aws-sdk/client-s3").S3Client, bucket: string, prefix?: string, cacheMs?: number }} opts
 */
function createModelsStore(opts) {
  const s3Client = opts.s3Client;
  const bucket = String(opts.bucket || "").trim();
  const rootPrefix = normalizePrefix(opts.prefix || "models");
  const ttlMs = Math.max(5_000, Number(opts.cacheMs) || 45_000);

  if (!bucket || !s3Client) {
    return {
      enabled: false,
      isSafeModelName,
      isSafeObjectBasename,
      async listModels() {
        throw new Error("models_not_configured");
      },
      async listModelFiles() {
        throw new Error("models_not_configured");
      },
      async getModelManifest() {
        throw new Error("models_not_configured");
      },
      async openModelObject() {
        throw new Error("models_not_configured");
      },
    };
  }

  let modelsCache = null;
  let modelsPromise = null;
  /** name -> { scannedAt, files, objects } */
  const filesCache = new Map();

  function s3Uri() {
    return `s3://${bucket}/${rootPrefix}`;
  }

  function modelPrefix(name) {
    return `${joinPrefix(rootPrefix, name)}/`;
  }

  async function listModels({ force = false } = {}) {
    const now = Date.now();
    if (!force && modelsCache && now - modelsCache.scannedAt < ttlMs) {
      return modelsCache.models;
    }
    if (!modelsPromise) {
      modelsPromise = (async () => {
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
            if (folder && isSafeModelName(folder)) names.add(folder);
          }
          token = resp.NextContinuationToken;
        } while (token);
        const models = [...names].sort((a, b) => a.localeCompare(b));
        modelsCache = { scannedAt: Date.now(), models };
        modelsPromise = null;
        return models;
      })().catch((err) => {
        modelsPromise = null;
        throw err;
      });
    }
    return modelsPromise;
  }

  async function listModelObjects(name, { force = false } = {}) {
    if (!isSafeModelName(name)) throw new Error("invalid_model");
    const now = Date.now();
    const cached = filesCache.get(name);
    if (!force && cached && now - cached.scannedAt < ttlMs) return cached;

    const pref = modelPrefix(name);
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
        if (!rel || rel.includes("/")) continue;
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
    };
    filesCache.set(name, entry);
    if (filesCache.size > 80) {
      const keys = [...filesCache.keys()];
      for (let i = 0; i < keys.length - 60; i++) filesCache.delete(keys[i]);
    }
    return entry;
  }

  async function listModelFiles(name, opts) {
    const entry = await listModelObjects(name, opts);
    return entry.files;
  }

  async function getModelManifest(name) {
    const listing = await listModelObjects(name, { force: true });
    if (!listing.objects.length) {
      const err = new Error("model_empty");
      err.code = "model_empty";
      throw err;
    }
    return {
      kind: "s3_tree",
      source: "model",
      name,
      file_count: listing.objects.length,
      source_uri: s3Uri(),
      files: listing.objects.map((o) => ({
        name: o.basename,
        size_bytes: o.size,
        etag: o.etag || null,
        last_modified: o.last_modified,
      })),
      manifest_path_suffix_template: `/api/v1/agents/{agent_id}/installator/models/${encodeURIComponent(name)}/manifest`,
      object_path_suffix_template: `/api/v1/agents/{agent_id}/installator/models/${encodeURIComponent(name)}/objects/{file}`,
    };
  }

  async function openModelObject(name, fileName) {
    if (!isSafeModelName(name)) throw new Error("invalid_model");
    if (!isSafeObjectBasename(fileName)) throw new Error("invalid_object");
    const listing = await listModelObjects(name);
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
    isSafeModelName,
    isSafeObjectBasename,
    listModels,
    listModelFiles,
    getModelManifest,
    openModelObject,
  };
}

module.exports = {
  createModelsStore,
  isSafeModelName,
};
