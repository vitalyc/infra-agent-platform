const fs = require("fs");
const fsp = require("fs").promises;
const path = require("path");
const fg = require("fast-glob");
const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");
let buildLogObjectKey;
try {
  // Repo-root version (dev)
  ({ buildLogObjectKey } = require(path.join(__dirname, "..", "..", "lib", "logs-s3.js")));
} catch {
  // Standalone deploy version (production)
  ({ buildLogObjectKey } = require("./logs-s3"));
}

/** Reserved S3/CP identity for agent-service PM2 console logs (portal Host Logs → Agent console). */
const AGENT_CONSOLE_SERVICE_TYPE = "infra-agent-service";
const AGENT_CONSOLE_INSTANCE_KEY = "_console_";

function defaultAgentConsoleGlobs(platform = process.platform) {
  if (platform === "win32") {
    return [
      "C:/infra-agent/shared/logs/out.log",
      "C:/infra-agent/shared/logs/err.log",
      // Common PM2 home layout when ecosystem out_file is not the deploy shared path.
      "C:/pm2/home/logs/infra-agent-service-out.log",
      "C:/pm2/home/logs/infra-agent-service-error.log",
    ];
  }
  return [
    "/opt/infra-agent/shared/logs/out.log",
    "/opt/infra-agent/shared/logs/err.log",
    "/root/.pm2/logs/infra-agent-service-out.log",
    "/root/.pm2/logs/infra-agent-service-error.log",
  ];
}

/**
 * Resolve agent console log_targets from optional comma-separated env override or platform defaults.
 * @param {string|null|undefined} overrideCsv
 * @param {string} [platform]
 */
function agentConsoleTargets(overrideCsv, platform = process.platform) {
  const raw = String(overrideCsv || "").trim();
  const paths = raw
    ? raw
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)
    : defaultAgentConsoleGlobs(platform);
  return paths.map((value) => ({ kind: "file_glob", value }));
}

async function expandLogTargets(logTargets) {
  const files = new Set();
  if (!Array.isArray(logTargets)) return [];
  for (const t of logTargets) {
    if (!t || t.kind !== "file_glob" || !t.value) continue;
    const pattern = String(t.value).replace(/\\/g, "/");
    const paths = await fg(pattern, { absolute: true, onlyFiles: true, unique: true, followSymbolicLinks: false });
    for (const p of paths) files.add(p);
  }
  return Array.from(files);
}

/**
 * Directory prefix of a glob before the first wildcard.
 * Nested: C:/app/log plus star-star/star.log → C:/app/log
 * Flat: C:/app/logs/star.log → C:/app/logs
 */
function globRootDir(pattern) {
  const posix = String(pattern || "").replace(/\\/g, "/");
  const star = posix.search(/[*?]/);
  const before = (star === -1 ? posix : posix.slice(0, star)).replace(/\/+$/, "");
  const asFs = before.replace(/\//g, path.sep);
  if (star === -1) return path.dirname(path.resolve(asFs));
  return path.resolve(asFs);
}

function relPathUnderGlob(absPath, globPattern) {
  const root = globRootDir(globPattern);
  let rel;
  try {
    rel = path.relative(root, absPath);
  } catch {
    return path.basename(absPath);
  }
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return path.basename(absPath);
  return rel.replace(/\\/g, "/");
}

/**
 * Unique absolute files with a relative path from the matching glob root.
 * Nested job folders stay distinct (unlike collapsing on basename).
 */
async function expandLogTargetsWithRel(logTargets) {
  /** @type {Map<string, string>} */
  const byAbs = new Map();
  if (!Array.isArray(logTargets)) return [];
  for (const t of logTargets) {
    if (!t || t.kind !== "file_glob" || !t.value) continue;
    const pattern = String(t.value).replace(/\\/g, "/");
    const paths = await fg(pattern, { absolute: true, onlyFiles: true, unique: true, followSymbolicLinks: false });
    for (const p of paths) {
      if (!byAbs.has(p)) byAbs.set(p, relPathUnderGlob(p, t.value));
    }
  }
  return Array.from(byAbs.entries()).map(([absPath, relPath]) => ({ absPath, relPath }));
}

async function readTailBytes(absPath, maxBytes) {
  const st = await fsp.stat(absPath);
  const size = st.size;
  const start = size > maxBytes ? size - maxBytes : 0;
  const len = size - start;
  const fd = await fsp.open(absPath, "r");
  try {
    const buf = Buffer.alloc(len);
    await fd.read(buf, 0, len, start);
    return { buf, truncated: start > 0, size, mtimeMs: st.mtimeMs };
  } finally {
    await fd.close();
  }
}

async function selectNewestFilePerRelPath(entries) {
  const byRel = new Map();
  for (const entry of entries || []) {
    const absPath = entry.absPath;
    const relPath = entry.relPath || path.basename(absPath);
    let st;
    try {
      st = await fsp.stat(absPath);
    } catch {
      continue;
    }
    const current = byRel.get(relPath);
    if (!current || Number(st.mtimeMs || 0) > Number(current.mtimeMs || 0)) {
      byRel.set(relPath, { absPath, relPath, mtimeMs: Number(st.mtimeMs || 0) });
    }
  }
  return Array.from(byRel.values()).map((x) => ({ absPath: x.absPath, relPath: x.relPath }));
}

class LogUploader {
  constructor(opts) {
    this.store = opts.store;
    this.agentId = opts.agentId;
    this.bucket = opts.bucket || null;
    this.region = opts.region || process.env.AWS_REGION || "us-east-1";
    this.prefix = opts.prefix || "infra-agent-logs";
    this.mode = String(opts.mode || "s3").trim().toLowerCase();
    this.uploadViaControlPlane = typeof opts.uploadViaControlPlane === "function" ? opts.uploadViaControlPlane : null;
    this.intervalMs = opts.intervalMs;
    this.maxUploadBytes = opts.maxUploadBytes;
    this.verbose = Boolean(opts.verbose);
    this.agentConsoleLogGlobs = opts.agentConsoleLogGlobs != null ? String(opts.agentConsoleLogGlobs) : "";
    this.client = this.mode === "s3" && this.bucket ? new S3Client({ region: this.region }) : null;
    /** @type {Map<string, { size: number, mtimeMs: number }>} */
    this.lastUploaded = new Map();
    this.lastRun = null;
    this.lastError = null;
  }

  enabled() {
    if (this.mode === "control_plane") return Boolean(this.uploadViaControlPlane);
    return Boolean(this.client && this.bucket);
  }

  /** Drop size/mtime skip cache so the next tick re-uploads unchanged files. */
  resetSkipCache() {
    this.lastUploaded.clear();
  }

  async uploadOneFile(serviceType, instanceKey, absPath, relPath) {
    const basename = path.basename(absPath);
    const fileRelPath = relPath || basename;
    const key = buildLogObjectKey({
      prefix: this.prefix,
      agentId: this.agentId,
      serviceType,
      instanceKey,
      fileRelPath,
      fileBasename: basename,
    });
    const { buf, truncated, size, mtimeMs } = await readTailBytes(absPath, this.maxUploadBytes);
    const cacheKey = absPath;
    const prev = this.lastUploaded.get(cacheKey);
    if (prev && prev.size === size && prev.mtimeMs === mtimeMs) {
      return { skipped: true, key, basename, relPath: fileRelPath };
    }

    const body = buf;
    if (this.mode === "control_plane") {
      await this.uploadViaControlPlane({
        serviceType,
        instanceKey,
        absPath,
        relPath: fileRelPath,
        key,
        body,
        truncated,
        size,
        mtimeMs,
      });
    } else {
      const cmd = new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: "text/plain; charset=utf-8",
        Metadata: {
          "agent-id": String(this.agentId),
          "service-type": String(serviceType),
          "source-path": absPath.slice(0, 1024),
          "original-size": String(size),
          "upload-truncated": truncated ? "true" : "false",
          "uploaded-at": new Date().toISOString(),
        },
      });
      await this.client.send(cmd);
    }
    this.lastUploaded.set(cacheKey, { size, mtimeMs });
    if (this.verbose) {
      // eslint-disable-next-line no-console
      const target = this.mode === "control_plane" ? `control-plane:${key}` : `s3://${this.bucket}/${key}`;
      console.log(`[log-upload] upload ok ${target} bytes=${body.length} src_size=${size} truncated=${truncated}`);
    }
    return { skipped: false, key, basename, relPath: fileRelPath, bytes: body.length, truncated, size };
  }

  /**
   * Upload log_targets for one logical service identity into results counters.
   * @param {{ service_type: string, instance_key: string, log_targets: object[] }} job
   * @param {{ ok: number, skipped: number, unreadable: number, errors: object[] }} results
   */
  async uploadTargetsForIdentity(job, results) {
    const serviceType = job.service_type;
    const instanceKey = job.instance_key;
    const targets = job.log_targets;
    if (!Array.isArray(targets) || !targets.length) {
      if (this.verbose) {
        // eslint-disable-next-line no-console
        console.log(`[log-upload] ${serviceType} (${instanceKey}): no log_targets`);
      }
      return;
    }
    let entries = [];
    try {
      entries = await expandLogTargetsWithRel(targets);
      if (this.verbose) {
        // eslint-disable-next-line no-console
        console.log(`[log-upload] ${serviceType} (${instanceKey}): glob -> ${entries.length} file(s)`, entries.map((e) => e.absPath));
      } else if (entries.length === 0) {
        // eslint-disable-next-line no-console
        console.log(
          `[log-upload] ${serviceType} (${instanceKey}): log_targets matched 0 files (patterns: ${targets
            .filter((t) => t && t.kind === "file_glob")
            .map((t) => t.value)
            .join(", ")})`,
        );
      }
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      results.errors.push({ service_type: serviceType, instance_key: instanceKey, phase: "glob", message: msg });
      // eslint-disable-next-line no-console
      console.warn(`[log-upload] ${serviceType} (${instanceKey}): glob error: ${msg}`);
      return;
    }
    const deduped = await selectNewestFilePerRelPath(entries);
    if (this.verbose && deduped.length !== entries.length) {
      // eslint-disable-next-line no-console
      console.log(
        `[log-upload] ${serviceType} (${instanceKey}): deduped by rel path ${entries.length} -> ${deduped.length} (kept newest mtime per relative path)`,
      );
    }
    for (const { absPath, relPath } of deduped) {
      try {
        await fsp.access(absPath, fs.constants.R_OK);
      } catch {
        results.unreadable += 1;
        if (this.verbose) {
          // eslint-disable-next-line no-console
          console.log(`[log-upload] skip unreadable: ${absPath}`);
        }
        continue;
      }
      try {
        const r = await this.uploadOneFile(serviceType, instanceKey, absPath, relPath);
        if (r.skipped) {
          results.skipped += 1;
          if (this.verbose) {
            // eslint-disable-next-line no-console
            console.log(`[log-upload] skip unchanged: ${r.relPath || r.basename} (${absPath})`);
          }
        } else {
          results.ok += 1;
          if (!this.verbose) {
            // eslint-disable-next-line no-console
            const target = this.mode === "control_plane" ? `control-plane:${r.key}` : `s3://${this.bucket}/${r.key}`;
            console.log(`[log-upload] uploaded ${r.relPath || r.basename} -> ${target} (${r.bytes} bytes)`);
          }
        }
      } catch (e) {
        const msg = e && e.message ? e.message : String(e);
        results.errors.push({
          service_type: serviceType,
          instance_key: instanceKey,
          file: absPath,
          message: msg,
        });
        // eslint-disable-next-line no-console
        console.warn(`[log-upload] upload failed ${absPath}: ${msg}`);
      }
    }
  }

  async tick() {
    if (!this.enabled()) return;
    const now = Date.now();
    const started = Date.now();
    const snap = this.store.getInventorySnapshot(now);
    const results = { ok: 0, skipped: 0, unreadable: 0, errors: [] };

    // Always upload agent PM2 console (even when inventory is empty).
    await this.uploadTargetsForIdentity(
      {
        service_type: AGENT_CONSOLE_SERVICE_TYPE,
        instance_key: AGENT_CONSOLE_INSTANCE_KEY,
        log_targets: agentConsoleTargets(this.agentConsoleLogGlobs),
      },
      results,
    );

    if (snap.length === 0 && this.verbose) {
      // eslint-disable-next-line no-console
      console.log("[log-upload] tick: inventory empty — only agent console targets considered");
    }

    for (const row of snap) {
      const meta = row.meta || {};
      await this.uploadTargetsForIdentity(
        {
          service_type: row.service_type,
          instance_key: row.instance_key,
          log_targets: meta.log_targets,
        },
        results,
      );
    }

    const ms = Date.now() - started;
    this.lastRun = {
      at: new Date().toISOString(),
      ms,
      uploaded: results.ok,
      skipped: results.skipped,
      unreadable: results.unreadable,
      errors: results.errors.slice(0, 20),
    };
    this.lastError = results.errors.length ? results.errors[0].message : null;
    // eslint-disable-next-line no-console
    console.log(
      `[log-upload] tick done: instances=${snap.length} uploaded=${results.ok} skipped_unchanged=${results.skipped} unreadable=${results.unreadable} errors=${results.errors.length} ${ms}ms`,
    );
  }
}

module.exports = {
  LogUploader,
  expandLogTargets,
  expandLogTargetsWithRel,
  globRootDir,
  relPathUnderGlob,
  agentConsoleTargets,
  defaultAgentConsoleGlobs,
  AGENT_CONSOLE_SERVICE_TYPE,
  AGENT_CONSOLE_INSTANCE_KEY,
};
