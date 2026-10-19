/**
 * Agent delivery for a Script Maker catalog pick: one object or one prefix
 * under the same S3 roots the operator browser uses (logs excluded).
 * Hosts fetch a manifest + objects from control-plane. They do not call s3-files.
 */
const { ListObjectsV2Command, GetObjectCommand, HeadObjectCommand, S3Client } = require("@aws-sdk/client-s3");

const MAX_FILES = 20000;

const ROOT_SPECS = [
  {
    id: "infra-agent",
    label: "Agent installer",
    bucketKey: "INFRA_AGENT_INSTALLER_S3_BUCKET",
    prefixKey: "INFRA_AGENT_INSTALLER_S3_PREFIX",
    regionKey: "INFRA_AGENT_INSTALLER_S3_REGION",
    defaultBucket: "infra-agent-platform-packages",
    defaultPrefix: "infra-agent",
  },
  {
    id: "commands",
    label: "Install packages",
    bucketKey: "CONTROL_PLANE_COMMANDS_S3_BUCKET",
    prefixKey: "CONTROL_PLANE_COMMANDS_S3_PREFIX",
    regionKey: "CONTROL_PLANE_COMMANDS_S3_REGION",
    defaultPrefix: "commands",
  },
  {
    id: "installator",
    label: "installator",
    bucketKey: "CONTROL_PLANE_INSTALLATOR_DATA_S3_BUCKET",
    prefixKey: "CONTROL_PLANE_INSTALLATOR_DATA_S3_PREFIX",
    regionKey: "CONTROL_PLANE_INSTALLATOR_DATA_S3_REGION",
    defaultBucket: "installator-data",
    defaultPrefix: "versions",
  },
  {
    id: "models",
    label: "Models",
    bucketKey: "CONTROL_PLANE_MODELS_S3_BUCKET",
    prefixKey: "CONTROL_PLANE_MODELS_S3_PREFIX",
    regionKey: "CONTROL_PLANE_MODELS_S3_REGION",
    defaultBucket: "tgi-prod-models",
    defaultPrefix: "models",
  },
];

function fail(code, extra) {
  const err = new Error(code);
  err.code = code;
  if (extra && typeof extra === "object") Object.assign(err, extra);
  return err;
}

function normalizePrefix(prefix) {
  return String(prefix || "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

function pick(config, key, fallback = "") {
  const v = config && config[key];
  if (v == null) return fallback;
  const s = String(v).trim();
  return s || fallback;
}

/** Non-empty relative key. Trailing slash marks a folder. Rejects the location root. */
function isSafeCatalogKey(key) {
  const raw = String(key == null ? "" : key).replace(/\\/g, "/");
  if (!raw || raw.length > 1024) return false;
  if (/[\0\r\n]/.test(raw)) return false;
  if (raw.startsWith("/") || raw.includes("//")) return false;
  const trimmed = raw.replace(/\/+$/, "");
  if (!trimmed) return false;
  const parts = trimmed.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return false;
  return parts.every((p) => p.length <= 255);
}

function isSafeCatalogObjectName(name) {
  const raw = String(name || "").replace(/\\/g, "/");
  if (!raw || raw.endsWith("/") || raw.length > 1024) return false;
  return isSafeCatalogKey(raw);
}

function isDeliveryRootId(id) {
  return ROOT_SPECS.some((spec) => spec.id === id);
}

function basename(key) {
  const trimmed = String(key || "").replace(/\/+$/, "");
  const i = trimmed.lastIndexOf("/");
  return i >= 0 ? trimmed.slice(i + 1) : trimmed;
}

function joinKey(rootPrefix, relativeKey) {
  const root = normalizePrefix(rootPrefix);
  const rel = String(relativeKey || "").replace(/\\/g, "/").replace(/^\/+/, "");
  return root ? `${root}/${rel}` : rel;
}

function isMissingObject(err) {
  const name = err && (err.name || err.Code);
  const status = err && err.$metadata && err.$metadata.httpStatusCode;
  return name === "NotFound" || name === "NoSuchKey" || status === 404;
}

function createCatalogFilesStore(config) {
  const defaultRegion = pick(config, "AWS_REGION", "us-east-1") || "us-east-1";
  const clients = new Map();

  function clientFor(region) {
    const key = region || defaultRegion;
    if (!clients.has(key)) clients.set(key, new S3Client({ region: key }));
    return clients.get(key);
  }

  const roots = [];
  for (const spec of ROOT_SPECS) {
    const bucket = pick(config, spec.bucketKey, spec.defaultBucket || "");
    if (!bucket || !isDeliveryRootId(spec.id)) continue;
    const prefix = normalizePrefix(pick(config, spec.prefixKey, spec.defaultPrefix || ""));
    const region = pick(config, spec.regionKey, "") || defaultRegion;
    roots.push({
      id: spec.id,
      label: spec.label,
      bucket,
      prefix,
      region,
      client: clientFor(region),
    });
  }
  const byId = new Map(roots.map((r) => [r.id, r]));

  function requireRoot(rootId) {
    const id = String(rootId || "").trim();
    if (!isDeliveryRootId(id)) throw fail("invalid_root");
    const root = byId.get(id);
    if (!root) throw fail("unknown_root");
    return root;
  }

  async function listPrefixObjects(root, relativePrefix) {
    const s3Prefix = joinKey(root.prefix, relativePrefix.replace(/\/+$/, ""));
    const listPrefix = s3Prefix.endsWith("/") ? s3Prefix : `${s3Prefix}/`;
    const files = [];
    let token;
    do {
      const resp = await root.client.send(
        new ListObjectsV2Command({
          Bucket: root.bucket,
          Prefix: listPrefix,
          ContinuationToken: token,
        }),
      );
      for (const obj of resp.Contents || []) {
        const key = String(obj.Key || "");
        if (!key || key.endsWith("/") || !key.startsWith(listPrefix)) continue;
        const name = key.slice(listPrefix.length);
        if (!isSafeCatalogObjectName(name)) throw fail("invalid_key");
        files.push({
          name,
          size_bytes: obj.Size != null ? Number(obj.Size) : 0,
          etag: obj.ETag ? String(obj.ETag).replace(/"/g, "") : null,
          last_modified: obj.LastModified ? obj.LastModified.toISOString() : null,
        });
        if (files.length > MAX_FILES) throw fail("catalog_too_large", { maxFiles: MAX_FILES });
      }
      token = resp.NextContinuationToken;
    } while (token);
    files.sort((a, b) => a.name.localeCompare(b.name));
    return files;
  }

  async function getManifest(rootId, catalogKey) {
    const root = requireRoot(rootId);
    const key = String(catalogKey || "").replace(/\\/g, "/");
    if (!isSafeCatalogKey(key)) throw fail("invalid_key");
    const folder = key.endsWith("/");
    if (folder) {
      const files = await listPrefixObjects(root, key);
      if (!files.length) throw fail("catalog_empty");
      return {
        kind: "s3_tree",
        source: "catalog",
        name: `${root.id}/${key}`,
        root: root.id,
        prefix: key,
        file_count: files.length,
        files,
      };
    }
    const objectKey = joinKey(root.prefix, key);
    let head;
    try {
      head = await root.client.send(new HeadObjectCommand({ Bucket: root.bucket, Key: objectKey }));
    } catch (err) {
      if (isMissingObject(err)) throw fail("object_not_found");
      throw err;
    }
    return {
      kind: "s3_tree",
      source: "catalog",
      name: `${root.id}/${key}`,
      root: root.id,
      prefix: key,
      file_count: 1,
      files: [
        {
          name: basename(key),
          size_bytes: head.ContentLength != null ? Number(head.ContentLength) : 0,
          etag: head.ETag ? String(head.ETag).replace(/"/g, "") : null,
          last_modified: head.LastModified ? head.LastModified.toISOString() : null,
        },
      ],
    };
  }

  async function openObject(rootId, catalogKey, objectName) {
    const root = requireRoot(rootId);
    const key = String(catalogKey || "").replace(/\\/g, "/");
    const name = String(objectName || "").replace(/\\/g, "/");
    if (!isSafeCatalogKey(key) || !isSafeCatalogObjectName(name)) throw fail("invalid_key");
    let relativeObject;
    if (key.endsWith("/")) {
      relativeObject = `${key}${name}`;
    } else if (name !== basename(key)) {
      throw fail("object_not_found");
    } else {
      relativeObject = key;
    }
    if (!isSafeCatalogKey(relativeObject) || relativeObject.endsWith("/")) throw fail("invalid_key");
    const objectKey = joinKey(root.prefix, relativeObject);
    let resp;
    try {
      resp = await root.client.send(new GetObjectCommand({ Bucket: root.bucket, Key: objectKey }));
    } catch (err) {
      if (isMissingObject(err)) throw fail("object_not_found");
      throw err;
    }
    return {
      basename: name,
      key: objectKey,
      contentType: resp.ContentType || "application/octet-stream",
      contentLength: resp.ContentLength != null ? Number(resp.ContentLength) : null,
      etag: resp.ETag ? String(resp.ETag).replace(/"/g, "") : "",
      body: resp.Body,
    };
  }

  return {
    roots: roots.map(({ id, label, bucket, prefix, region }) => ({ id, label, bucket, prefix, region })),
    getManifest,
    openObject,
  };
}

module.exports = {
  MAX_FILES,
  ROOT_SPECS,
  createCatalogFilesStore,
  isSafeCatalogKey,
  isSafeCatalogObjectName,
  isDeliveryRootId,
};
