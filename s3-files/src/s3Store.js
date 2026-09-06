const {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
} = require("@aws-sdk/client-s3");
const {
  toS3Key,
  toS3Prefix,
  toRelativeKey,
  parentPrefix,
  basename,
  isSafeRelativeKey,
  stripTrailingSlash,
} = require("./keys");
const { isSafeRootId, resolveRoots, pickDefaultRootId } = require("./roots");

function createS3Store(config) {
  const listMaxKeys = Math.max(1, Math.min(1000, Number(config.S3_FILES_LIST_MAX_KEYS) || 200));
  const roots = resolveRoots(config);
  const clients = new Map();

  function clientFor(region) {
    const key = region || "us-east-1";
    if (!clients.has(key)) clients.set(key, new S3Client({ region: key }));
    return clients.get(key);
  }

  const byId = new Map(roots.map((r) => [r.id, { ...r, client: clientFor(r.region) }]));
  const defaultRootId = pickDefaultRootId(roots);

  function listRoots() {
    return roots.map(({ id, label, bucket, prefix, region, s3_uri }) => ({
      id,
      label,
      bucket,
      prefix,
      region,
      s3_uri,
    }));
  }

  function requireRoot(rootId) {
    const id = String(rootId || defaultRootId).trim() || defaultRootId;
    if (!isSafeRootId(id)) throw new Error("unknown_root");
    const root = byId.get(id);
    if (!root) throw new Error("unknown_root");
    return root;
  }

  function describe() {
    return { roots: listRoots(), default_root: defaultRootId };
  }

  async function list({ root: rootId, prefix = "", continuationToken = null, maxKeys = listMaxKeys } = {}) {
    const root = requireRoot(rootId);
    const relativePrefix = prefix ? (String(prefix).endsWith("/") ? prefix : `${stripTrailingSlash(prefix)}/`) : "";
    if (!isSafeRelativeKey(relativePrefix)) throw new Error("invalid_key");
    const s3Prefix = toS3Prefix(root.prefix, relativePrefix);
    const resp = await root.client.send(
      new ListObjectsV2Command({
        Bucket: root.bucket,
        Prefix: s3Prefix,
        Delimiter: "/",
        ContinuationToken: continuationToken || undefined,
        MaxKeys: Math.max(1, Math.min(1000, Number(maxKeys) || listMaxKeys)),
      }),
    );

    const prefixes = [];
    for (const cp of resp.CommonPrefixes || []) {
      const rel = toRelativeKey(root.prefix, cp.Prefix);
      if (rel == null || !isSafeRelativeKey(rel)) continue;
      prefixes.push({
        name: basename(rel),
        prefix: rel.endsWith("/") ? rel : `${rel}/`,
      });
    }

    const objects = [];
    for (const obj of resp.Contents || []) {
      const key = String(obj.Key || "");
      if (!key || key === s3Prefix) continue;
      const rel = toRelativeKey(root.prefix, key);
      if (rel == null || !isSafeRelativeKey(rel)) continue;
      if (rel.endsWith("/")) continue;
      objects.push({
        key: rel,
        name: basename(rel),
        size: obj.Size != null ? Number(obj.Size) : 0,
        last_modified: obj.LastModified ? obj.LastModified.toISOString() : null,
        etag: obj.ETag ? String(obj.ETag).replace(/"/g, "") : "",
      });
    }

    prefixes.sort((a, b) => a.name.localeCompare(b.name));
    objects.sort((a, b) => a.name.localeCompare(b.name));

    return {
      root: root.id,
      prefix: relativePrefix,
      parent: relativePrefix ? parentPrefix(relativePrefix) : null,
      prefixes,
      objects,
      truncated: Boolean(resp.IsTruncated),
      continuation_token: resp.NextContinuationToken || null,
      key_count: Number(resp.KeyCount) || prefixes.length + objects.length,
    };
  }

  async function head(rootId, relativeKey) {
    const root = requireRoot(rootId);
    const key = toS3Key(root.prefix, relativeKey);
    const resp = await root.client.send(new HeadObjectCommand({ Bucket: root.bucket, Key: key }));
    return {
      root: root.id,
      key: String(relativeKey),
      name: basename(relativeKey),
      size: resp.ContentLength != null ? Number(resp.ContentLength) : 0,
      last_modified: resp.LastModified ? resp.LastModified.toISOString() : null,
      content_type: resp.ContentType || "application/octet-stream",
      etag: resp.ETag ? String(resp.ETag).replace(/"/g, "") : "",
    };
  }

  async function open(rootId, relativeKey) {
    const root = requireRoot(rootId);
    const key = toS3Key(root.prefix, relativeKey);
    const resp = await root.client.send(new GetObjectCommand({ Bucket: root.bucket, Key: key }));
    return {
      body: resp.Body,
      contentType: resp.ContentType || "application/octet-stream",
      contentLength: resp.ContentLength,
      etag: resp.ETag ? String(resp.ETag).replace(/"/g, "") : "",
      name: basename(relativeKey),
    };
  }

  async function put({ root: rootId, relativeKey, body, contentType }) {
    const root = requireRoot(rootId);
    const key = toS3Key(root.prefix, relativeKey);
    if (key.endsWith("/")) throw new Error("invalid_key");
    await root.client.send(
      new PutObjectCommand({
        Bucket: root.bucket,
        Key: key,
        Body: body,
        ContentType: contentType || "application/octet-stream",
      }),
    );
    return { root: root.id, key: String(relativeKey), name: basename(relativeKey), size: body ? body.length : 0 };
  }

  async function putFolder(rootId, relativePrefix) {
    const root = requireRoot(rootId);
    const prefix = String(relativePrefix || "").replace(/\\/g, "/");
    const withSlash = prefix.endsWith("/") ? prefix : `${stripTrailingSlash(prefix)}/`;
    if (!isSafeRelativeKey(withSlash)) throw new Error("invalid_key");
    const key = toS3Prefix(root.prefix, withSlash);
    await root.client.send(
      new PutObjectCommand({
        Bucket: root.bucket,
        Key: key,
        Body: Buffer.alloc(0),
        ContentType: "application/x-directory",
      }),
    );
    return { root: root.id, prefix: withSlash, name: basename(withSlash) };
  }

  async function remove(rootId, relativeKey) {
    const root = requireRoot(rootId);
    const key = toS3Key(root.prefix, relativeKey);
    await root.client.send(new DeleteObjectCommand({ Bucket: root.bucket, Key: key }));
    return { root: root.id, key: String(relativeKey), deleted: true };
  }

  return {
    enabled: roots.length > 0,
    defaultRootId,
    listRoots,
    describe,
    requireRoot,
    list,
    head,
    open,
    put,
    putFolder,
    remove,
  };
}

module.exports = { createS3Store };
