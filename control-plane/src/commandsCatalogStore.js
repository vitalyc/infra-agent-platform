const fs = require("fs");
const path = require("path");
const { ListObjectsV2Command, GetObjectCommand } = require("@aws-sdk/client-s3");
const commandsCatalog = require("./commandsCatalog");
const commandsPlatform = require(path.join(__dirname, "..", "..", "lib", "commands-platform.js"));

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

async function readS3Body(client, bucket, key) {
  const resp = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  const chunks = [];
  for await (const chunk of resp.Body) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function createDiskCommandsCatalog(commandsRoot) {
  const root = path.resolve(String(commandsRoot || "").trim());

  return {
    mode: "disk",
    describeRoot() {
      return root;
    },
    describeDir(platformKey) {
      if (!platformKey) return root;
      return commandsPlatform.resolvePlatformDir(root, platformKey);
    },
    listAvailablePlatforms() {
      return commandsPlatform.listAvailablePlatforms(root);
    },
    listPackagesForPlatform(platformKey) {
      return commandsCatalog.listPackagesForPlatform(root, platformKey);
    },
    getPackageCommands(packageKey, platformKey) {
      return commandsCatalog.getPackageCommands(root, packageKey, platformKey);
    },
    async readPackageZip(packageKey, platformKey) {
      const resolved = commandsCatalog.resolvePackageZipPath(root, packageKey, platformKey);
      if (!resolved) return null;
      return {
        buffer: fs.readFileSync(resolved.zipPath),
        catalog_scope: resolved.catalog_scope,
        commands_dir: resolved.commands_dir,
        zipPath: resolved.zipPath,
      };
    },
    invalidateIndex() {
      // Disk catalog has no index cache.
    },
  };
}

function createS3CommandsCatalog({ s3Client, bucket, prefix, region, cacheMs }) {
  const rootPrefix = normalizePrefix(prefix);
  const ttlMs = Math.max(5_000, Number(cacheMs) || 45_000);
  let indexCache = null;
  let indexPromise = null;
  /** s3Key#etag -> { buffer, sha256, size_bytes } */
  const zipCache = new Map();

  function s3Uri() {
    return `s3://${bucket}/${rootPrefix}`;
  }

  function describeDir(platformKey) {
    if (!platformKey) return s3Uri();
    return `s3://${bucket}/${joinPrefix(rootPrefix, platformKey)}`;
  }

  function parseZipEntryKey(key) {
    if (!key.startsWith(rootPrefix ? `${rootPrefix}/` : "") && rootPrefix) return null;
    const rel = rootPrefix ? key.slice(rootPrefix.length + 1) : key;
    const parts = rel.split("/").filter(Boolean);
    if (!parts.length) return null;
    const filename = parts[parts.length - 1];
    if (!filename.toLowerCase().endsWith(".zip")) return null;
    const packageKey = filename.slice(0, -4);
    if (!commandsCatalog.isSafePackageKey(packageKey)) return null;
    if (parts.length === 1) {
      return { package_key: packageKey, catalog_scope: "cross_platform", platform: null, s3Key: key };
    }
    if (parts.length === 2 && commandsPlatform.isPlatformSubdirName(parts[0])) {
      return {
        package_key: packageKey,
        catalog_scope: "platform",
        platform: parts[0],
        s3Key: key,
      };
    }
    return null;
  }

  async function listAllZipObjects() {
    const out = [];
    let token;
    const listPrefix = rootPrefix ? `${rootPrefix}/` : "";
    do {
      const resp = await s3Client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: listPrefix,
          ContinuationToken: token,
        }),
      );
      for (const obj of resp.Contents || []) {
        if (!obj.Key || !obj.Key.toLowerCase().endsWith(".zip")) continue;
        const parsed = parseZipEntryKey(obj.Key);
        if (!parsed) continue;
        out.push({
          ...parsed,
          size_bytes: obj.Size != null ? Number(obj.Size) : null,
          etag: obj.ETag ? String(obj.ETag).replace(/"/g, "") : "",
          last_modified: obj.LastModified ? obj.LastModified.toISOString() : null,
        });
      }
      token = resp.NextContinuationToken;
    } while (token);
    return out;
  }

  async function buildIndex() {
    const objects = await listAllZipObjects();
    const platforms = new Set();
    for (const obj of objects) {
      if (obj.platform) platforms.add(obj.platform);
    }
    for (const p of commandsPlatform.KNOWN_PLATFORMS) {
      const probePrefix = `${joinPrefix(rootPrefix, p)}/`;
      try {
        const resp = await s3Client.send(
          new ListObjectsV2Command({ Bucket: bucket, Prefix: probePrefix, MaxKeys: 1 }),
        );
        if ((resp.Contents || []).length > 0) platforms.add(p);
      } catch {
        // ignore
      }
    }
    return {
      scannedAt: Date.now(),
      objects,
      platforms: commandsPlatform.KNOWN_PLATFORMS.filter((p) => platforms.has(p)),
    };
  }

  async function getIndex({ force = false } = {}) {
    const now = Date.now();
    if (!force && indexCache && now - indexCache.scannedAt < ttlMs) return indexCache;
    if (!indexPromise) {
      indexPromise = buildIndex()
        .then((idx) => {
          indexCache = idx;
          indexPromise = null;
          return idx;
        })
        .catch((err) => {
          indexPromise = null;
          throw err;
        });
    }
    return indexPromise;
  }

  async function loadZipArtifact(entry) {
    const cacheKey = `${entry.s3Key}#${entry.etag}`;
    const cached = zipCache.get(cacheKey);
    if (cached) return cached;
    const buf = await readS3Body(s3Client, bucket, entry.s3Key);
    const meta = {
      buffer: buf,
      sha256: commandsCatalog.sha256Buffer(buf),
      size_bytes: buf.length,
    };
    zipCache.set(cacheKey, meta);
    if (zipCache.size > 100) {
      const keys = [...zipCache.keys()];
      for (let i = 0; i < keys.length - 80; i++) zipCache.delete(keys[i]);
    }
    return meta;
  }

  function resolvePackageEntry(index, packageKey, platformKey) {
    const platform = String(platformKey || "").trim();
    if (platform) {
      const inPlatform = index.objects.find(
        (p) => p.package_key === packageKey && p.catalog_scope === "platform" && p.platform === platform,
      );
      if (inPlatform) return inPlatform;
    }
    return index.objects.find((p) => p.package_key === packageKey && p.catalog_scope === "cross_platform") || null;
  }

  async function packageRowForPlatform(entry, platformKey) {
    const meta = await loadZipArtifact(entry);
    const commands = commandsCatalog.listCommandsInZipBuffer(meta.buffer, entry.package_key, platformKey);
    if (!commands.length) return null;
    return {
      package_key: entry.package_key,
      kind: "zip",
      catalog_scope: entry.catalog_scope,
      platform: entry.catalog_scope === "platform" ? entry.platform : platformKey || null,
      package_version: commandsCatalog.packageVersionFromZipBuffer(meta.buffer, entry.package_key),
      s3Key: entry.s3Key,
      etag: entry.etag,
      size_bytes: meta.size_bytes,
      filename: `${entry.package_key}.zip`,
      install_entries: commands.map((c) => c.entry_relative_path),
      ...commandsCatalog.operatorMetaFromZipBuffer(meta.buffer, entry.package_key),
    };
  }

  return {
    mode: "s3",
    bucket,
    region,
    describeRoot() {
      return s3Uri();
    },
    describeDir(platformKey) {
      return describeDir(platformKey);
    },
    async listAvailablePlatforms() {
      const index = await getIndex();
      return index.platforms.length ? index.platforms : [...commandsPlatform.KNOWN_PLATFORMS];
    },
    async listPackagesForPlatform(platformKey) {
      const index = await getIndex();
      const byKey = new Map();
      for (const obj of index.objects) {
        if (obj.catalog_scope === "cross_platform") {
          const row = await packageRowForPlatform(obj, platformKey);
          if (row) byKey.set(obj.package_key, row);
          continue;
        }
        if (platformKey && obj.platform === platformKey) {
          const row = await packageRowForPlatform(obj, platformKey);
          if (row) byKey.set(obj.package_key, row);
        }
      }
      return Array.from(byKey.values()).sort((a, b) => String(a.package_key).localeCompare(String(b.package_key)));
    },
    async getPackageCommands(packageKey, platformKey) {
      if (!commandsCatalog.isSafePackageKey(packageKey)) return null;
      const index = await getIndex();
      const entry = resolvePackageEntry(index, packageKey, platformKey);
      if (!entry) return null;
      const meta = await loadZipArtifact(entry);
      const commands = commandsCatalog.listCommandsInZipBuffer(meta.buffer, packageKey, platformKey);
      if (!commands.length) return null;
      return {
        kind: "zip",
        catalog_scope: entry.catalog_scope,
        commands_dir: describeDir(entry.platform || platformKey),
        sha256: meta.sha256,
        size_bytes: meta.size_bytes,
        platform: platformKey || entry.platform || null,
        package_version: commandsCatalog.packageVersionFromZipBuffer(meta.buffer, packageKey),
        commands,
        s3Key: entry.s3Key,
        ...commandsCatalog.operatorMetaFromZipBuffer(meta.buffer, packageKey),
      };
    },
    async readPackageZip(packageKey, platformKey) {
      const index = await getIndex();
      const entry = resolvePackageEntry(index, packageKey, platformKey);
      if (!entry) return null;
      const meta = await loadZipArtifact(entry);
      return {
        buffer: meta.buffer,
        catalog_scope: entry.catalog_scope,
        commands_dir: describeDir(entry.platform || platformKey),
        s3Key: entry.s3Key,
      };
    },
    invalidateIndex() {
      indexCache = null;
      indexPromise = null;
    },
  };
}

function createCommandsCatalog(config, s3Client) {
  const bucket = String(config.CONTROL_PLANE_COMMANDS_S3_BUCKET || "").trim();
  if (bucket && s3Client) {
    const region =
      String(config.CONTROL_PLANE_COMMANDS_S3_REGION || config.AWS_REGION || "us-east-1").trim() || "us-east-1";
    return createS3CommandsCatalog({
      s3Client,
      bucket,
      prefix: config.CONTROL_PLANE_COMMANDS_S3_PREFIX,
      region,
      cacheMs: config.CONTROL_PLANE_COMMANDS_CACHE_MS,
    });
  }
  return createDiskCommandsCatalog(config.CONTROL_PLANE_COMMANDS_DIR);
}

module.exports = {
  createCommandsCatalog,
  createDiskCommandsCatalog,
  createS3CommandsCatalog,
};
