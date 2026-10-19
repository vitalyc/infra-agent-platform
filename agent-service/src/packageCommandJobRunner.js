const fs = require("fs");
const path = require("path");
const os = require("os");
const http = require("http");
const https = require("https");
const crypto = require("crypto");
const { spawn } = require("child_process");
const AdmZip = require("adm-zip");

function resolvePackageJobWorkBase(configuredWorkDir) {
  const configured = String(configuredWorkDir || "").trim();
  if (configured) return configured;

  const cwd = process.cwd();
  if (path.basename(cwd) === "agent-service" && path.basename(path.dirname(cwd)) === "current") {
    return path.join(path.dirname(path.dirname(cwd)), "shared", "jobs");
  }
  if (path.basename(cwd) === "current") {
    return path.join(path.dirname(cwd), "shared", "jobs");
  }
  if (process.platform === "win32") return "C:\\infra-agent\\shared\\jobs";
  return "/opt/infra-agent/shared/jobs";
}

async function ensurePackageJobWorkRoot(workBase, agentId, jobId) {
  const primary = path.join(workBase, agentId, jobId);
  try {
    await fs.promises.mkdir(primary, { recursive: true });
    return primary;
  } catch (e) {
    if (e && e.code !== "EACCES" && e.code !== "EPERM") throw e;
    const uid = typeof process.getuid === "function" ? String(process.getuid()) : "";
    const scope = uid || process.env.USERNAME || process.env.USER || "agent";
    const fallback = path.join(os.tmpdir(), "infra-agent-jobs", scope, agentId, jobId);
    await fs.promises.mkdir(fallback, { recursive: true });
    // eslint-disable-next-line no-console
    console.warn(
      `[package-jobs] work dir fallback: ${fallback} (${e.code} creating ${primary})`,
    );
    return fallback;
  }
}

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function formatBytes(n) {
  const b = Number(n);
  if (!Number.isFinite(b) || b < 0) return "?";
  if (b < 1024) return `${b} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = b / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} ${units[i]}`;
}

/**
 * Wraps a progress sink so it is called at most once per `minIntervalMs` (plus any forced call),
 * and enriches each snapshot with transfer rate and ETA derived from a moving window.
 *
 * Throttling is the whole point: progress fires per network chunk, while the control plane
 * persists a single overwritten field — sending every chunk would be thousands of writes.
 */
function createProgressReporter(send, minIntervalMs) {
  const minMs = Math.max(500, Number(minIntervalMs) || 3000);
  const startedAt = Date.now();
  let lastSentAt = 0;
  let windowAt = startedAt;
  let windowBytes = 0;
  let rate = null;

  return function report(snapshot, force) {
    const now = Date.now();
    const bytesDone = Number(snapshot.bytes_done) || 0;

    const windowMs = now - windowAt;
    if (windowMs >= 1000) {
      const observed = ((bytesDone - windowBytes) * 1000) / windowMs;
      // Smooth so a single slow chunk does not make the ETA jump around.
      rate = rate == null ? observed : rate * 0.7 + observed * 0.3;
      windowAt = now;
      windowBytes = bytesDone;
    }

    if (!force && now - lastSentAt < minMs) return;
    lastSentAt = now;

    const bytesTotal = Number(snapshot.bytes_total) || null;
    const remaining = bytesTotal != null ? Math.max(0, bytesTotal - bytesDone) : null;
    const etaSeconds = remaining != null && rate != null && rate > 1024 ? Math.round(remaining / rate) : null;

    send({
      ...snapshot,
      elapsed_seconds: Math.floor((now - startedAt) / 1000),
      rate_bytes_per_sec: rate != null && rate >= 0 ? Math.round(rate) : null,
      eta_seconds: etaSeconds,
    });
  };
}

/** A bearer token argument may be a fixed string, or a getter resolved fresh on every attempt. */
function resolveBearerToken(bearerToken) {
  return typeof bearerToken === "function" ? bearerToken() : bearerToken;
}

/**
 * @param {string|(() => string)} bearerToken - **must be a getter for anything long-running.**
 *   The agent's control_token rotates on its own timer, independent of any download (see the
 *   heartbeat loop in server.js) and the previous token stops working the instant a new one is
 *   issued — no grace period. A token captured once before a multi-file, multi-minute transfer
 *   can rotate out from under it partway through, failing a later file with 401 even though
 *   nothing about the transfer itself is wrong. Resolving fresh per request (and retrying once
 *   on 401) closes that window; passing a plain string is still supported for callers that
 *   genuinely have a fixed token (tests, one-shot scripts).
 */
function fetchBinary(urlString, timeoutMs, bearerToken, onData, _retriedOn401) {
  const u = new URL(urlString);
  if (u.protocol === "file:") {
    const fp = path.normalize(path.fileURLToPath(u.href));
    return fs.promises.readFile(fp);
  }
  const lib = u.protocol === "https:" ? https : http;
  const token = resolveBearerToken(bearerToken);
  const headers = {};
  if (token && (u.protocol === "https:" || u.protocol === "http:")) {
    headers.Authorization = `Bearer ${token}`;
  }
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        method: "GET",
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + (u.search || ""),
        headers,
      },
      (res) => {
        if (res.statusCode === 301 || res.statusCode === 302) {
          const loc = res.headers.location;
          res.resume();
          if (!loc) return reject(new Error("redirect_without_location"));
          return fetchBinary(new URL(loc, u).toString(), timeoutMs, bearerToken, onData)
            .then(resolve)
            .catch(reject);
        }
        if (res.statusCode === 401 && !_retriedOn401 && typeof bearerToken === "function") {
          // Likely a rotated control_token, not a real auth failure — resolve a fresh one once.
          res.resume();
          return fetchBinary(urlString, timeoutMs, bearerToken, onData, true).then(resolve).catch(reject);
        }
        if (res.statusCode !== 200) {
          res.resume();
          const err = new Error(`download_http_${res.statusCode}`);
          err.statusCode = res.statusCode;
          return reject(err);
        }
        const chunks = [];
        res.on("data", (c) => {
          chunks.push(c);
          if (!onData) return;
          // A throw here (e.g. deadline exceeded) would be an uncaught exception inside a
          // stream event handler and would kill the agent, so turn it into a rejection.
          try {
            onData(c.length);
          } catch (e) {
            try {
              req.destroy();
            } catch {
              /* ignore */
            }
            reject(e);
          }
        });
        res.on("end", () => resolve(Buffer.concat(chunks)));
      },
    );
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error("download_timeout")));
    req.end();
  });
}

function fetchJson(urlString, timeoutMs, bearerToken) {
  return fetchBinary(urlString, timeoutMs, bearerToken).then((buf) => {
    try {
      return JSON.parse(buf.toString("utf8"));
    } catch (e) {
      throw new Error("invalid_json_response");
    }
  });
}

/**
 * Stream GET body to a file; verifies Content-Length when present.
 * `onData(chunkBytes)` fires per chunk so callers can report live transfer progress.
 *
 * @param {string|(() => string)} bearerToken - see fetchBinary: use a getter for anything that
 *   may outlive one control_token rotation interval.
 */
function downloadToFile(urlString, destPath, timeoutMs, bearerToken, onData, _retriedOn401) {
  const u = new URL(urlString);
  if (u.protocol === "file:") {
    const fp = path.normalize(path.fileURLToPath(u.href));
    return fs.promises.copyFile(fp, destPath).then(() => fs.promises.stat(destPath).then((s) => s.size));
  }
  const lib = u.protocol === "https:" ? https : http;
  const token = resolveBearerToken(bearerToken);
  const headers = {};
  if (token && (u.protocol === "https:" || u.protocol === "http:")) {
    headers.Authorization = `Bearer ${token}`;
  }
  return new Promise((resolve, reject) => {
    const req = lib.request(
      {
        method: "GET",
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + (u.search || ""),
        headers,
      },
      (res) => {
        if (res.statusCode === 301 || res.statusCode === 302) {
          const loc = res.headers.location;
          res.resume();
          if (!loc) return reject(new Error("redirect_without_location"));
          return downloadToFile(new URL(loc, u).toString(), destPath, timeoutMs, bearerToken, onData)
            .then(resolve)
            .catch(reject);
        }
        if (res.statusCode === 401 && !_retriedOn401 && typeof bearerToken === "function") {
          // Likely a rotated control_token; nothing has been written to destPath yet at this
          // point (the write stream opens below, only on a 200), so a plain retry is safe.
          res.resume();
          return downloadToFile(urlString, destPath, timeoutMs, bearerToken, onData, true).then(resolve).catch(reject);
        }
        if (res.statusCode !== 200) {
          res.resume();
          const err = new Error(`download_http_${res.statusCode}`);
          err.statusCode = res.statusCode;
          return reject(err);
        }
        const expectedLen =
          res.headers["content-length"] != null ? Number(res.headers["content-length"]) : null;
        const out = fs.createWriteStream(destPath);
        let received = 0;
        let aborted = false;
        /** Turn a synchronous callback throw into a rejection (see fetchBinary). */
        const abort = (err) => {
          if (aborted) return;
          aborted = true;
          try {
            req.destroy();
          } catch {
            /* ignore */
          }
          try {
            out.destroy();
          } catch {
            /* ignore */
          }
          reject(err);
        };
        res.on("data", (c) => {
          received += c.length;
          if (!onData) return;
          try {
            onData(c.length);
          } catch (e) {
            abort(e);
          }
        });
        res.pipe(out);
        out.on("finish", () => {
          if (aborted) return;
          if (expectedLen != null && Number.isFinite(expectedLen) && received !== expectedLen) {
            return reject(new Error(`download_incomplete_${received}_of_${expectedLen}`));
          }
          resolve(received);
        });
        out.on("error", (e) => abort(e));
        res.on("error", (e) => abort(e));
      },
    );
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error("download_timeout")));
    req.end();
  });
}

function s3TreeReuseKey(artifact) {
  const source = String((artifact && artifact.source) || "installator_version").trim() || "installator_version";
  const name = String((artifact && artifact.name) || "").trim();
  if (!name) return null;
  return `${source}:${name}`;
}

/** Flat basename or nested relative path. Rejects traversal. */
function isSafeS3TreeObjectName(name) {
  const raw = String(name || "").trim().replace(/\\/g, "/");
  if (!raw || raw.length > 1024 || raw.startsWith("/") || raw.endsWith("/")) return false;
  if (/[\0\r\n]/.test(raw) || raw.includes("//")) return false;
  const parts = raw.split("/");
  return parts.every((p) => p && p !== "." && p !== ".." && p.length <= 255);
}

function objectUrlFromManifestUrl(manifestUrl, fileName) {
  const u = new URL(manifestUrl);
  if (!u.pathname.endsWith("/manifest")) {
    throw new Error("invalid_s3_tree_manifest_url");
  }
  const name = String(fileName || "");
  // A slash in the path segment is decoded by URL parsers, so nested names go in the query.
  if (name.includes("/")) {
    u.pathname = `${u.pathname.slice(0, -"/manifest".length)}/objects`;
    u.searchParams.set("name", name);
    return u.toString();
  }
  u.pathname = `${u.pathname.slice(0, -"/manifest".length)}/objects/${encodeURIComponent(name)}`;
  return u.toString();
}

/**
 * Errors worth retrying: transient network failures, 5xx, and a transfer that came up short —
 * exactly what an arena's uplink produces, not what a real data/config problem looks like.
 *
 * Deliberately NOT retried: the job's own wall-clock deadline (retrying would defeat the point
 * of having one), and anything that indicates a real problem rather than a flaky link — an
 * invalid manifest, an unsafe path, a 4xx other than 401 (401 already gets one internal retry
 * with a fresh token inside fetchBinary/downloadToFile; a 401 that still fails after that is an
 * auth problem, not a network one).
 */
function isRetryableTransferError(err) {
  if (!err) return false;
  // Operator cancel and wall-clock deadline are intentional stops — never retry them.
  if (err.code === "download_deadline_exceeded" || err.code === "cancelled_by_operator") return false;
  if (err.statusCode === 502 || err.statusCode === 503 || err.statusCode === 504) return true;
  const msg = String((err && err.message) || err);
  return /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|socket hang up|download_timeout|download_incomplete_|size_mismatch:|sha256_mismatch/i.test(
    msg,
  );
}

function isCancelledByOperatorError(err) {
  return Boolean(err && err.code === "cancelled_by_operator");
}

/**
 * Retry a download attempt from scratch on a transient failure, with capped exponential backoff
 * plus jitter (so a whole fleet reconnecting after a venue-wide network blip doesn't retry in
 * lockstep). There is no byte-range resume here yet (see docs/improvement-plan.md, "Range +
 * resume") — each retry re-downloads the whole file, which is the right tradeoff for now given
 * these files are tens to a few hundred MB, not multi-GB.
 *
 * @param {(attempt: number) => Promise<T>} attemptFn
 * @param {{ maxAttempts?: number, baseDelayMs?: number, checkDeadline?: () => void, onRetry?: (attempt: number, maxAttempts: number, err: Error, delayMs: number) => void }} opts
 * @template T
 */
async function downloadWithRetry(attemptFn, opts) {
  const maxAttempts = Math.max(1, Number((opts && opts.maxAttempts) || 5));
  const baseDelayMs = Math.max(50, Number((opts && opts.baseDelayMs) || 500));
  const checkDeadline = opts && opts.checkDeadline;
  const onRetry = opts && opts.onRetry;

  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (checkDeadline) checkDeadline();
    try {
      // eslint-disable-next-line no-await-in-loop
      return await attemptFn(attempt);
    } catch (e) {
      lastErr = e;
      if (attempt >= maxAttempts || !isRetryableTransferError(e)) throw e;
      const delayMs = Math.min(8000, baseDelayMs * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
      if (onRetry) onRetry(attempt, maxAttempts, e, delayMs);
      if (checkDeadline) checkDeadline(); // don't sleep past a deadline that has already passed
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

/**
 * Sync a manifest-described S3 folder into `extractRoot`.
 *
 * @param {object} opts
 * @param {string|(() => string)} opts.bearerToken - **pass the live getter, not a captured
 *   string.** This can run for many minutes across dozens of files; the agent's control_token
 *   rotates on its own independent timer mid-transfer, and a token resolved once up front will
 *   go stale partway through (see fetchBinary/downloadToFile doc comments).
 * @param {(p: object) => void} [opts.onProgress] throttled by the caller-supplied reporter
 * @param {() => void} [opts.checkDeadline] throws when the job's wall-clock budget is spent
 *   or when an operator cancel lands mid-transfer (same hook — see checkInterrupt in
 *   runPackageCommandJob). Checked between files and on every download chunk so a multi-GB
 *   transfer does not ignore cancel until the current file finishes.
 * @param {(text: string) => Promise<void>} [opts.onFileDone] one job-log line per finished file
 * @param {number} [opts.downloadMaxAttempts] retry budget per file — see downloadWithRetry
 * @param {number} [opts.downloadRetryBaseMs] backoff base — see downloadWithRetry
 */
async function materializeS3Tree(opts) {
  const {
    manifestUrl,
    extractRoot,
    timeoutMs,
    bearerToken,
    jobId,
    onProgress,
    checkDeadline,
    onFileDone,
    downloadMaxAttempts,
    downloadRetryBaseMs,
  } = opts;
  const retryOpts = { maxAttempts: downloadMaxAttempts, baseDelayMs: downloadRetryBaseMs, checkDeadline };

  if (checkDeadline) checkDeadline();
  const manifest = await downloadWithRetry(() => fetchJson(manifestUrl, timeoutMs, bearerToken), {
    ...retryOpts,
    onRetry: (attempt, max, e, delayMs) => {
      // eslint-disable-next-line no-console
      console.warn(
        `[package-jobs] job=${jobId} s3_tree manifest attempt ${attempt}/${max} failed (${e && e.message ? e.message : e}); retrying in ${delayMs}ms`,
      );
    },
  });
  const files = Array.isArray(manifest.files) ? manifest.files : [];
  if (!files.length) throw new Error("s3_tree_empty");

  const bytesTotal = files.reduce((sum, f) => {
    const n = f && f.size_bytes != null ? Number(f.size_bytes) : 0;
    return sum + (Number.isFinite(n) && n > 0 ? n : 0);
  }, 0);

  await fs.promises.rm(extractRoot, { recursive: true, force: true });
  await fs.promises.mkdir(extractRoot, { recursive: true });

  let bytesDone = 0;
  let filesDone = 0;
  if (onProgress) {
    onProgress({
      files_done: 0,
      files_total: files.length,
      bytes_done: 0,
      bytes_total: bytesTotal || null,
      current_file: null,
    });
  }

  for (const f of files) {
    if (checkDeadline) checkDeadline();
    const name = String((f && f.name) || "").trim().replace(/\\/g, "/");
    if (!isSafeS3TreeObjectName(name)) {
      throw new Error(`unsafe_object_name:${name || "?"}`);
    }
    const dest = safeResolveUnder(extractRoot, name);
    await fs.promises.mkdir(path.dirname(dest), { recursive: true });
    const fileUrl = objectUrlFromManifestUrl(manifestUrl, name);
    const expected = f.size_bytes != null && Number.isFinite(Number(f.size_bytes)) ? Number(f.size_bytes) : null;
    // eslint-disable-next-line no-console
    console.log(
      `[package-jobs] job=${jobId} s3_tree file=${name} (${filesDone + 1}/${files.length}) expected=${expected != null ? expected : "?"}`,
    );

    const bytesBefore = bytesDone;
    // No byte-range resume yet (docs/improvement-plan.md, "Range + resume"): a retry restarts
    // this file from 0. fileBytes therefore lives INSIDE the attempt closure so each retry starts
    // counting from zero, and bytesDone is always recomputed as bytesBefore + this attempt's
    // bytes — never accumulated across attempts, or a failed attempt's bytes would double-count.
    const got = await downloadWithRetry(
      async () => {
        let fileBytes = 0;
        const bytes = await downloadToFile(fileUrl, dest, Math.max(timeoutMs, 120000), bearerToken, (n) => {
          fileBytes += n;
          bytesDone = bytesBefore + fileBytes;
          if (onProgress) {
            onProgress({
              files_done: filesDone,
              files_total: files.length,
              bytes_done: bytesDone,
              bytes_total: bytesTotal || null,
              current_file: name,
              current_file_bytes: fileBytes,
              current_file_total: expected,
            });
          }
          if (checkDeadline) checkDeadline();
        });
        if (expected != null && bytes !== expected) {
          throw new Error(`size_mismatch:${name}:${bytes}_vs_${expected}`);
        }
        return bytes;
      },
      {
        ...retryOpts,
        onRetry: (attempt, max, e, delayMs) => {
          // Rewind: the partial/wrong-size attempt didn't happen, so the overall transfer total
          // must not reflect it — otherwise the progress bar visibly jumps backward on retry.
          bytesDone = bytesBefore;
          // eslint-disable-next-line no-console
          console.warn(
            `[package-jobs] job=${jobId} s3_tree file=${name} attempt ${attempt}/${max} failed (${e && e.message ? e.message : e}); retrying in ${delayMs}ms`,
          );
          if (onProgress) {
            onProgress({
              files_done: filesDone,
              files_total: files.length,
              bytes_done: bytesDone,
              bytes_total: bytesTotal || null,
              current_file: name,
              current_file_bytes: 0,
              current_file_total: expected,
            });
          }
        },
      },
    );

    filesDone += 1;
    bytesDone = bytesBefore + got;
    if (onFileDone) {
      await onFileDone(`  ${filesDone}/${files.length} ${name} — ${formatBytes(got)}\n`);
    }
    if (onProgress) {
      onProgress(
        {
          files_done: filesDone,
          files_total: files.length,
          bytes_done: bytesDone,
          bytes_total: bytesTotal || null,
          current_file: name,
          current_file_bytes: got,
          current_file_total: expected,
        },
        true,
      );
    }
  }
  return {
    fileCount: files.length,
    source: manifest.source || null,
    name: manifest.name || null,
    bytesTotal,
  };
}

function safeResolveUnder(root, rel) {
  const normalized = path.normalize(rel).replace(/^(\.\.(\/|\\|$))+/, "");
  const abs = path.resolve(root, normalized);
  const rootAbs = path.resolve(root);
  if (!abs.startsWith(rootAbs + path.sep) && abs !== rootAbs) {
    throw new Error("entry_path_escape");
  }
  return abs;
}

/** Resolve per-agent bundle URL (multi-target jobs may keep {agent_id} or another agent id in the path). */
function resolveArtifactDownloadUrl(urlStr, agentId) {
  let resolved = String(urlStr || "");
  if (resolved.includes("{agent_id}")) {
    resolved = resolved.replace(/\{agent_id\}/g, encodeURIComponent(agentId));
  } else {
    resolved = resolved.replace(
      /(\/api\/v1\/agents\/)([^/]+)(\/command-bundles\/)/,
      `$1${encodeURIComponent(agentId)}$3`,
    );
  }
  return resolved;
}

async function postJson(requestJson, url, token, body, timeoutMs) {
  return requestJson("POST", url, token, body, timeoutMs);
}

/** Returns true if a process id still exists (Unix signal 0 / Windows noop). */
function isProcessAlive(pid) {
  const n = Number(pid);
  if (!Number.isFinite(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

function killProcessTree(child, signal) {
  if (!child || child.pid == null) return;
  const sig = signal || "SIGTERM";
  if (process.platform !== "win32") {
    try {
      process.kill(-child.pid, sig);
      return;
    } catch (_) {
      /* fall through */
    }
  }
  try {
    child.kill(sig);
  } catch (_) {
    /* ignore */
  }
}

/**
 * Runs one package_command job: download zip, verify sha256, extract, spawn entry.
 * @param {object} opts
 * @param {object} opts.job - assignment payload from control plane
 * @param {string} opts.agentId
 * @param {string} opts.controlPlaneBaseUrl
 * @param {string} opts.controlToken
 * @param {function} opts.requestJson - (method, url, token, body, timeoutMs) => Promise
 * @param {number} opts.timeoutMs
 * @param {object|null} [opts.localUiBridge]
 * @param {boolean} [opts.skipUserApproval] - skip approval gate (recipe sub-steps)
 * @param {boolean} [opts.forceUserApproval] - run approval gate even on non-Windows (unit tests)
 * @param {boolean} [opts.skipTerminalResult] - do not POST final /result (parent recipe owns terminal state)
 * @param {string|null} [opts.reuseExtractRoot] - skip download/extract; use this dir (recipe cache)
 * @param {object} [opts.progressContext] - {step_id, step_index, steps_total} for recipe sub-steps
 * @param {function} [opts.pushParentLog] - append a line to the parent recipe's job log
 */
async function runPackageCommandJob(opts) {
  const job = opts.job;
  const agentId = opts.agentId;
  const base = String(opts.controlPlaneBaseUrl || "").replace(/\/+$/, "");
  const getToken =
    typeof opts.getControlToken === "function"
      ? opts.getControlToken
      : () => opts.controlToken;
  const timeoutMs = Number(opts.timeoutMs || 30000);
  const requestJson = opts.requestJson;
  const localUiBridge = opts.localUiBridge || null;
  const skipUserApproval = Boolean(opts.skipUserApproval);
  // agent-ui is Windows-only; Linux would otherwise sit in awaiting_user with nobody to answer
  // (and an in-memory timeout that dies on agent restart). Tests may force the gate on any OS.
  const supportsInteractiveApproval = process.platform === "win32" || Boolean(opts.forceUserApproval);
  const skipTerminalResult = Boolean(opts.skipTerminalResult);
  // Recipe parent owns job status; avoid leaving shared job stuck in "downloading".
  const skipStateUpdates =
    opts.skipStateUpdates != null ? Boolean(opts.skipStateUpdates) : skipTerminalResult;
  const reuseExtractRoot = opts.reuseExtractRoot ? String(opts.reuseExtractRoot) : null;
  const shouldRun = !(job.entry && job.entry.run === false);
  const progressContext =
    opts.progressContext && typeof opts.progressContext === "object" ? opts.progressContext : {};
  const pushParentLog = typeof opts.pushParentLog === "function" ? opts.pushParentLog : null;
  // Retry budget for a flaky link (arena/on-prem networks, unlike the control-plane's own
  // well-behaved AWS connection). Defaults match config.js so callers that don't wire config
  // through (scripts, tests) still retry rather than failing on the first blip.
  const downloadMaxAttempts = opts.downloadMaxAttempts != null ? Number(opts.downloadMaxAttempts) : 5;
  const downloadRetryBaseMs = opts.downloadRetryBaseMs != null ? Number(opts.downloadRetryBaseMs) : 500;
  // Operator cancel support (see cancelSignal.js). Null-safe: scripts/tests may omit it.
  // Recipe sub-steps pass the parent job's CancelSignal so a cancel mid-download (or mid-run)
  // aborts the transfer instead of waiting until the next step boundary.
  const cancelSignal = opts.cancelSignal || null;

  const jobId = job.job_id;
  async function postState(state, detail) {
    if (skipStateUpdates) return;
    await postJson(
      requestJson,
      `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/state`,
      getToken(),
      {
        job_id: jobId,
        agent_id: agentId,
        state,
        ts: new Date().toISOString(),
        ...(detail && typeof detail === "object" ? { detail } : {}),
      },
      timeoutMs,
    );
  }
  async function postResult(body) {
    if (skipTerminalResult) return;
    await postJson(
      requestJson,
      `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/result`,
      getToken(),
      body,
      timeoutMs,
    );
  }
  /**
   * "Defer" requeues the job on control-plane (status back to "queued" + retry_after) instead of
   * ending it — see control-plane's Store.deferJob. Deliberately NOT gated by skipTerminalResult:
   * a recipe sub-step never reaches this (its own approval block is skipped via skipUserApproval),
   * so in practice this only ever runs for a top-level job that owns its own terminal state.
   */
  async function postDefer(minutes) {
    await postJson(
      requestJson,
      `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/defer`,
      getToken(),
      { job_id: jobId, agent_id: agentId, minutes },
      timeoutMs,
    );
  }
  // Matches control-plane's DEFAULT_DEFER_MINUTES; used when the operator didn't pick a specific
  // snooze length in agent-ui (or the job's own local UI bridge doesn't support recording one).
  const deferDefaultMinutes = opts.deferDefaultMinutes != null ? Number(opts.deferDefaultMinutes) : 10;
  /**
   * Progress is NOT gated by skipStateUpdates on purpose: inside a recipe the parent owns
   * job status, but a multi-GB download would then report nothing at all — which is exactly
   * how a healthy transfer became indistinguishable from a hung one.
   */
  function postProgress(snapshot) {
    const body = {
      job_id: jobId,
      agent_id: agentId,
      phase: "downloading",
      ...progressContext,
      ...snapshot,
    };
    postJson(requestJson, `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/progress`, getToken(), body, timeoutMs)
      // Progress is advisory: never fail a running install because a ping did not land.
      .catch((e) => {
        // eslint-disable-next-line no-console
        console.warn(`[package-jobs] job=${jobId} progress post failed: ${e && e.message ? e.message : e}`);
      });
  }
  const progressIntervalMs = Number(opts.progressIntervalMs || 3000);
  const reportProgress = createProgressReporter(postProgress, progressIntervalMs);

  /**
   * Wall-clock budget for download + run only. Must start *after* agent-ui approval: portal jobs
   * use user_approval_timeout_seconds (often 600) with a shorter timeout_seconds for the work
   * itself; counting the wait against the budget made auto-accept immediately fail with
   * download_deadline_exceeded and no install logs.
   */
  const jobBudgetSec = job.timeout_seconds != null ? Number(job.timeout_seconds) : 7200;
  const jobBudgetMs = Math.max(60_000, Math.min(jobBudgetSec * 1000, 24 * 3600 * 1000));
  let budgetStartedAt = 0;
  function checkDeadline() {
    if (!budgetStartedAt) return;
    if (Date.now() - budgetStartedAt > jobBudgetMs) {
      const err = new Error(`download_deadline_exceeded_${Math.floor(jobBudgetMs / 1000)}s`);
      err.code = "download_deadline_exceeded";
      throw err;
    }
  }
  /**
   * Download/sync interrupt hook: operator cancel + wall-clock deadline.
   *
   * Passed into materializeS3Tree / zip download as `checkDeadline` (historical name — the
   * transfer layer already invokes that callback between files and on every chunk). Without the
   * cancel half, a multi-GB s3_tree transfer kept running for hours after Cancel in the portal
   * (job stuck in "cancelling…") because cancel was only checked at step boundaries and while a
   * child process was spawned — never during download itself.
   */
  function checkInterrupt() {
    if (cancelSignal && cancelSignal.isCancelled(jobId)) {
      const err = new Error("cancelled_by_operator");
      err.code = "cancelled_by_operator";
      throw err;
    }
    checkDeadline();
  }

  const workBase = resolvePackageJobWorkBase(opts.workDir);
  // eslint-disable-next-line no-console
  console.log(
    `[package-jobs] run start job=${jobId} ref=${job.command_ref || ""} agent=${agentId} work_base=${workBase}`,
  );
  const policy = job.policy && typeof job.policy === "object" ? job.policy : {};
  if (policy.require_user_approval && !skipUserApproval && !supportsInteractiveApproval) {
    // eslint-disable-next-line no-console
    console.log(
      `[package-jobs] job=${jobId} skip require_user_approval on ${process.platform} (agent-ui is Windows-only)`,
    );
  }
  if (policy.require_user_approval && !skipUserApproval && supportsInteractiveApproval) {
    await postState("awaiting_user", { reason: "awaiting_agent_ui" });
    const approvalTimeoutSec =
      policy.user_approval_timeout_seconds != null ? Number(policy.user_approval_timeout_seconds) : 600;
    const approvalTimeoutMs = Math.max(10_000, Math.min(approvalTimeoutSec * 1000, 7 * 24 * 3600 * 1000));
    const autoAcceptOnTimeout = policy.user_approval_auto_accept_on_timeout !== false;
    if (!localUiBridge) {
      await postResult({
        job_id: jobId,
        agent_id: agentId,
        state: "failed",
        exit_code: null,
        duration_seconds: 0,
        cancelled: false,
        reason: "agent_ui_bridge_missing",
      });
      // eslint-disable-next-line no-console
      console.log(`[package-jobs] job=${jobId} failed (require_user_approval but no local UI bridge)`);
      return { failed: true, reason: "agent_ui_bridge_missing" };
    }
    // A cancel request can arrive while a job sits waiting on agent-ui with nobody there to
    // answer it — race it against the approval promise so DevOps has a way to reach in, since an
    // operator (or lack of one) is the only other thing that can resolve this wait.
    const approvalPromise = localUiBridge.waitForPackageJobApproval(job, approvalTimeoutMs);
    const decision = cancelSignal
      ? await Promise.race([approvalPromise, cancelSignal.waitForCancel(jobId).then(() => "operator_cancel")])
      : await approvalPromise;
    if (decision === "operator_cancel") {
      // Dismiss the now-pointless agent-ui prompt (and clean up the bridge's own waiter state) —
      // otherwise the popup would keep showing a job the portal already reports as cancelled.
      localUiBridge.cancelForOperator(jobId);
      try {
        await postResult({
          job_id: jobId,
          agent_id: agentId,
          state: "cancelled",
          exit_code: null,
          duration_seconds: 0,
          cancelled: true,
          reason: "cancelled_by_operator",
        });
      } catch (e) {
        // Control-plane may already have finalized awaiting_user cancels immediately.
        const msg = e && e.message ? String(e.message) : String(e);
        if (!/job_already_terminal/i.test(msg)) throw e;
      }
      // eslint-disable-next-line no-console
      console.log(`[package-jobs] job=${jobId} cancelled by operator while awaiting approval`);
      return { cancelled: true, reason: "cancelled_by_operator" };
    }
    if (decision === "timeout") {
      if (autoAcceptOnTimeout) {
        // eslint-disable-next-line no-console
        console.log(
          `[package-jobs] job=${jobId} approval timed out after ${Math.floor(approvalTimeoutMs / 1000)}s — auto-accepting`,
        );
        await postState("awaiting_user", {
          reason: "approval_auto_accepted",
          timeout_seconds: Math.floor(approvalTimeoutMs / 1000),
        });
        // continue to download/run
      } else {
        await postResult({
          job_id: jobId,
          agent_id: agentId,
          state: "failed",
          exit_code: null,
          duration_seconds: Math.floor(approvalTimeoutMs / 1000),
          cancelled: false,
          reason: "approval_timeout",
        });
        return { failed: true, reason: "approval_timeout" };
      }
    }
    if (decision === "cancel") {
      await postResult({
        job_id: jobId,
        agent_id: agentId,
        state: "user_rejected",
        exit_code: null,
        duration_seconds: 0,
        cancelled: true,
        reason: "user_rejected_in_agent_ui",
      });
      return { user_rejected: true };
    }
    if (decision === "defer") {
      const minutes =
        typeof localUiBridge.takeDeferMinutes === "function"
          ? localUiBridge.takeDeferMinutes(jobId, deferDefaultMinutes)
          : deferDefaultMinutes;
      await postDefer(minutes);
      // eslint-disable-next-line no-console
      console.log(`[package-jobs] job=${jobId} deferred by operator via agent-ui for ${minutes}m`);
      return { deferred: true, minutes };
    }
    // approve → continue
  }

  budgetStartedAt = Date.now();
  const t0 = Date.now();
  const artifact = job.package && job.package.artifact ? job.package.artifact : {};
  const artifactKind = String(artifact.kind || "zip").trim() || "zip";
  const isS3Tree = artifactKind === "s3_tree";
  const expectedSha = String(artifact.sha256 || "").toLowerCase().trim();
  const reuseKey = isS3Tree ? s3TreeReuseKey(artifact) : expectedSha || null;

  let extractRoot;
  if (reuseExtractRoot && fs.existsSync(reuseExtractRoot)) {
    extractRoot = reuseExtractRoot;
    // eslint-disable-next-line no-console
    console.log(`[package-jobs] job=${jobId} reusing extract ${extractRoot}`);
    await postState("running", { reuse_extract: true });
  } else {
    let workRoot;
    try {
      workRoot = await ensurePackageJobWorkRoot(workBase, agentId, jobId);
    } catch (e) {
      const reason = e && e.code ? `work_dir_${String(e.code).toLowerCase()}` : "work_dir_error";
      await postResult({
        job_id: jobId,
        agent_id: agentId,
        state: "failed",
        exit_code: null,
        duration_seconds: Math.floor((Date.now() - t0) / 1000),
        cancelled: false,
        reason,
      });
      throw e;
    }
    // Stable path per recipe job + package so later steps can reuse
    const pkgKey = String((job.package && job.package.package_key) || artifact.name || "pkg").replace(
      /[^\w.\-]+/g,
      "_",
    );
    const treeSource = String(artifact.source || "");
    const treeFolder = treeSource === "model" ? "models" : treeSource === "catalog" ? "catalog" : "versions";
    extractRoot = path.join(workRoot, treeFolder, pkgKey || "pkg");

    await postState("downloading", { extract_root: extractRoot, artifact_kind: artifactKind });

    const urlStr = resolveArtifactDownloadUrl(String(artifact.url || ""), agentId);
    if (!urlStr) throw new Error("missing_artifact");
    if (!isS3Tree && !expectedSha) throw new Error("missing_artifact");

    if (isS3Tree) {
      // eslint-disable-next-line no-console
      console.log(`[package-jobs] job=${jobId} s3_tree sync to ${extractRoot} manifest=${urlStr}`);
      try {
        const sync = await materializeS3Tree({
          manifestUrl: urlStr,
          extractRoot,
          timeoutMs: Math.max(timeoutMs, 120000),
          // Pass the getter itself (not getToken() — see materializeS3Tree's doc comment).
          bearerToken: getToken,
          jobId,
          onProgress: reportProgress,
          checkDeadline: checkInterrupt,
          onFileDone: pushParentLog,
          downloadMaxAttempts,
          downloadRetryBaseMs,
        });
        // eslint-disable-next-line no-console
        console.log(
          `[package-jobs] job=${jobId} s3_tree synced files=${sync.fileCount} source=${sync.source || "?"} name=${sync.name || "?"}`,
        );
      } catch (e) {
        if (isCancelledByOperatorError(e)) {
          // eslint-disable-next-line no-console
          console.log(`[package-jobs] job=${jobId} s3_tree download cancelled by operator`);
          await postResult({
            job_id: jobId,
            agent_id: agentId,
            state: "cancelled",
            exit_code: null,
            duration_seconds: Math.floor((Date.now() - t0) / 1000),
            cancelled: true,
            reason: "cancelled_by_operator",
          });
          return { cancelled: true, reason: "cancelled_by_operator", extractRoot, reuseKey };
        }
        const reason = e && e.message ? String(e.message).slice(0, 120) : "s3_tree_download_failed";
        await postResult({
          job_id: jobId,
          agent_id: agentId,
          state: "failed",
          exit_code: null,
          duration_seconds: Math.floor((Date.now() - t0) / 1000),
          cancelled: false,
          reason,
        });
        return { failed: true, reason, extractRoot, reuseKey };
      }
    } else {
      // eslint-disable-next-line no-console
      console.log(
        `[package-jobs] job=${jobId} downloading to ${extractRoot} from ${urlStr}`,
      );
      const zipTotal =
        artifact.size_bytes != null && Number.isFinite(Number(artifact.size_bytes))
          ? Number(artifact.size_bytes)
          : null;
      reportProgress({ files_done: 0, files_total: 1, bytes_done: 0, bytes_total: zipTotal, current_file: pkgKey });
      let zipBuf;
      try {
        zipBuf = await downloadWithRetry(
          async () => {
            // zipDone lives inside the attempt closure: a retry restarts the whole zip from 0
            // (no byte-range resume yet), so a failed attempt's bytes must not carry over.
            let zipDone = 0;
            // getToken (not getToken()) — a large zip can also outlive a token rotation.
            const buf = await fetchBinary(urlStr, Math.max(timeoutMs, 120000), getToken, (n) => {
              zipDone += n;
              reportProgress({
                files_done: 0,
                files_total: 1,
                bytes_done: zipDone,
                bytes_total: zipTotal,
                current_file: pkgKey,
                current_file_bytes: zipDone,
                current_file_total: zipTotal,
              });
              checkInterrupt();
            });
            // Checked inside the retried attempt (not after) so a corrupted/truncated transfer
            // — the same failure mode a flaky arena link produces on any other file — gets the
            // same retry treatment instead of failing the job on one bad attempt.
            const gotSha = sha256Hex(buf);
            if (gotSha !== expectedSha) throw new Error("sha256_mismatch");
            return buf;
          },
          {
            maxAttempts: downloadMaxAttempts,
            baseDelayMs: downloadRetryBaseMs,
            checkDeadline: checkInterrupt,
            onRetry: (attempt, max, e, delayMs) => {
              // eslint-disable-next-line no-console
              console.warn(
                `[package-jobs] job=${jobId} zip download attempt ${attempt}/${max} failed (${e && e.message ? e.message : e}); retrying in ${delayMs}ms`,
              );
              reportProgress(
                { files_done: 0, files_total: 1, bytes_done: 0, bytes_total: zipTotal, current_file: pkgKey },
                true,
              );
            },
          },
        );
      } catch (e) {
        if (isCancelledByOperatorError(e)) {
          // eslint-disable-next-line no-console
          console.log(`[package-jobs] job=${jobId} zip download cancelled by operator`);
          await postResult({
            job_id: jobId,
            agent_id: agentId,
            state: "cancelled",
            exit_code: null,
            duration_seconds: Math.floor((Date.now() - t0) / 1000),
            cancelled: true,
            reason: "cancelled_by_operator",
          });
          return { cancelled: true, reason: "cancelled_by_operator", extractRoot, reuseKey };
        }
        // Without this the dispatcher only logs the error (agent server.js catch) and the job
        // stays "downloading" forever with no way to clear it.
        const reason = e && e.message ? String(e.message).slice(0, 120) : "zip_download_failed";
        await postResult({
          job_id: jobId,
          agent_id: agentId,
          state: "failed",
          exit_code: null,
          duration_seconds: Math.floor((Date.now() - t0) / 1000),
          cancelled: false,
          reason,
        });
        return { failed: true, reason, extractRoot, reuseKey };
      }
      reportProgress(
        {
          files_done: 1,
          files_total: 1,
          bytes_done: zipBuf.length,
          bytes_total: zipTotal || zipBuf.length,
          current_file: pkgKey,
        },
        true,
      );
      // eslint-disable-next-line no-console
      console.log(
        `[package-jobs] job=${jobId} downloaded ${zipBuf.length} bytes -> ${extractRoot} (in-memory zip; extracting next)`,
      );

      await fs.promises.rm(extractRoot, { recursive: true, force: true });
      await fs.promises.mkdir(extractRoot, { recursive: true });

      const zip = new AdmZip(zipBuf);
      zip.extractAllTo(extractRoot, true);
      // eslint-disable-next-line no-console
      console.log(`[package-jobs] job=${jobId} extracted to ${extractRoot}`);
    }
  }

  if (!shouldRun) {
    const durationSeconds = Math.floor((Date.now() - t0) / 1000);
    // eslint-disable-next-line no-console
    console.log(`[package-jobs] job=${jobId} download_only done duration_s=${durationSeconds}`);
    if (!skipTerminalResult) {
      await postResult({
        job_id: jobId,
        agent_id: agentId,
        state: "succeeded",
        exit_code: 0,
        duration_seconds: durationSeconds,
        cancelled: false,
        reason: null,
      });
    }
    return { exitCode: 0, extractRoot, sha256: expectedSha || null, reuseKey };
  }

  const rel = String((job.entry && job.entry.relative_path) || "").replace(/\\/g, "/");
  if (!rel || rel === ".") {
    await postResult({
      job_id: jobId,
      agent_id: agentId,
      state: "failed",
      exit_code: null,
      duration_seconds: Math.floor((Date.now() - t0) / 1000),
      cancelled: false,
      reason: "entry_missing",
    });
    return { failed: true, reason: "entry_missing", extractRoot, sha256: expectedSha || null, reuseKey };
  }
  const entryAbs = safeResolveUnder(extractRoot, rel);
  if (!fs.existsSync(entryAbs)) {
    await postResult({
      job_id: jobId,
      agent_id: agentId,
      state: "failed",
      exit_code: null,
      duration_seconds: Math.floor((Date.now() - t0) / 1000),
      cancelled: false,
      reason: "entry_missing",
    });
    return { failed: true, reason: "entry_missing", extractRoot, sha256: expectedSha || null, reuseKey };
  }

  await postState("running");

  const argvExtra = job.entry && Array.isArray(job.entry.argv_extra) ? job.entry.argv_extra.map(String) : [];
  const ext = path.extname(entryAbs).toLowerCase();
  const useShell = ext === ".bat" || ext === ".cmd";
  let spawnCmd = entryAbs;
  let spawnArgs = argvExtra;
  if (ext === ".sh") {
    spawnCmd = process.platform === "win32" ? "bash" : "/bin/bash";
    spawnArgs = [entryAbs, ...argvExtra];
  } else if (ext === ".ps1") {
    spawnCmd = process.platform === "win32" ? "powershell.exe" : "pwsh";
    spawnArgs = ["-ExecutionPolicy", "Bypass", "-File", entryAbs, ...argvExtra];
  }

  // eslint-disable-next-line no-console
  console.log(`[package-jobs] job=${jobId} spawn cwd=${extractRoot} cmd=${spawnCmd} args=${spawnArgs.join(" ")} shell=${useShell}`);

  const jobTimeoutSec = job.timeout_seconds != null ? Number(job.timeout_seconds) : 7200;
  const jobRunTimeoutMs = Math.max(60_000, Math.min(jobTimeoutSec * 1000, 24 * 3600 * 1000));

  const childEnv = { ...process.env };
  // Install scripts default APP_NAME for their own PM2 app; agent runs under APP_NAME=infra-agent-service.
  delete childEnv.APP_NAME;
  // Job id for install scripts (e.g. RELEASE_VERSION suffix); not set on the agent process itself.
  childEnv.RUN_ID = String(jobId);

  let seq = 0;
  async function pushLog(stream, text) {
    seq += 1;
    const chunk = String(text || "");
    if (chunk) {
      const tag = stream === "stderr" ? "stderr" : "stdout";
      // eslint-disable-next-line no-console
      console.log(`[package-jobs] job=${jobId} ${tag}: ${chunk.replace(/\r?\n$/, "")}`);
    }
    await postJson(requestJson, `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/logs`, getToken(), {
      job_id: jobId,
      agent_id: agentId,
      stream,
      seq,
      encoding: "utf8",
      text: chunk,
      ts: new Date().toISOString(),
    }, timeoutMs);
  }

  const useProcessGroup = process.platform !== "win32" && ext === ".sh";
  // Set inside the executor below when the ~1s cancel-check fires; read afterward to pick the
  // right terminal state. This is exactly the case that motivated the whole cancel mechanism: a
  // child stuck reading interactive stdin input that will never arrive (e.g. a compressor script
  // prompting "Enter the path of the folder to compress:") previously wedged the job — and every
  // other job behind it on this agent — forever, since nothing could kill it.
  let cancelledByOperator = false;
  // Set when the cancel check finds the pid already gone (e.g. an operator killed it directly,
  // out of band, via Task Manager) rather than us having to kill it ourselves. Distinguishing
  // this matters for the terminal reason reported below ("job_pid_not_found" instead of the
  // generic "cancelled_by_operator") — and, more importantly, this branch resolves the job
  // immediately instead of waiting on killProcessTree (a no-op against a pid that's already
  // gone) and then the livenessTimer's next 5s tick to notice.
  let cancelledPidMissing = false;
  const exitCode = await new Promise((resolve) => {
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      clearInterval(livenessTimer);
      if (cancelCheckTimer) clearInterval(cancelCheckTimer);
      resolve(code);
    };

    const child = spawn(spawnCmd, spawnArgs, {
      cwd: extractRoot,
      shell: useShell,
      windowsHide: true,
      env: childEnv,
      detached: useProcessGroup,
    });

    let timedOut = false;
    pushLog("stdout", `[agent] install process pid=${child.pid || "?"}\n`).catch(() => {});
    if (child.pid) {
      // Force-sent (bypasses the throttle) so it isn't dropped by a byte-progress send landing at
      // nearly the same moment. Surfaced in the portal so an operator can find it in Task Manager,
      // and used by a *different* agent-service instance (e.g. after a restart) to recognize and
      // self-heal a job it has no in-memory record of anymore — see active_job_pids.
      reportProgress({ phase: "running", pid: child.pid }, true);
    }

    const killTimer = setTimeout(() => {
      timedOut = true;
      pushLog("stderr", `[agent] Job exceeded timeout (${jobTimeoutSec}s); sending SIGTERM\n`).catch(() => {});
      killProcessTree(child, "SIGTERM");
      setTimeout(() => killProcessTree(child, "SIGKILL"), 5000);
    }, jobRunTimeoutMs);

    const livenessTimer = setInterval(() => {
      if (settled || timedOut) return;
      if (child.pid && !isProcessAlive(child.pid)) {
        pushLog(
          "stderr",
          `[agent] Install process pid=${child.pid} is no longer running (exited without close event); marking failed\n`,
        ).catch(() => {});
        finish(1);
      }
    }, 5000);

    // Operator cancel while the process is already running. An operator can always postpone or
    // reject a job before it starts, but per policy cannot interrupt one already in progress —
    // this is DevOps reaching in from the portal instead, for exactly the case an operator can't
    // fix locally (nobody there, or a script blocked on input nobody can answer).
    const cancelCheckTimer = cancelSignal
      ? setInterval(() => {
          if (settled || timedOut || cancelledByOperator) return;
          if (cancelSignal.isCancelled(jobId)) {
            cancelledByOperator = true;
            if (child.pid && !isProcessAlive(child.pid)) {
              // Already gone — most likely someone killed it directly (Task Manager) instead of
              // going through the portal's Cancel button, or it happened to exit at the same
              // moment. Resolve right now with a clear reason instead of sending a signal to a
              // pid that no longer exists and then waiting on the livenessTimer's next 5s tick.
              cancelledPidMissing = true;
              pushLog(
                "stderr",
                `[agent] Cancel requested by operator, but pid=${child.pid} was not found (process already exited)\n`,
              ).catch(() => {});
              finish(1);
              return;
            }
            pushLog("stderr", `[agent] Cancel requested by operator; sending SIGTERM\n`).catch(() => {});
            killProcessTree(child, "SIGTERM");
            setTimeout(() => killProcessTree(child, "SIGKILL"), 5000);
          }
        }, 1000)
      : null;

    child.stdout.on("data", (d) => {
      pushLog("stdout", d.toString("utf8")).catch(() => {});
    });
    child.stderr.on("data", (d) => {
      pushLog("stderr", d.toString("utf8")).catch(() => {});
    });
    child.on("error", (err) => {
      pushLog("stderr", err.message || String(err)).catch(() => {});
      finish(1);
    });
    child.on("close", (code) => {
      if (cancelledByOperator) {
        finish(code == null ? 1 : code);
        return;
      }
      if (timedOut) {
        finish(124);
        return;
      }
      finish(code == null ? 1 : code);
    });
  });

  const durationSeconds = Math.floor((Date.now() - t0) / 1000);
  // eslint-disable-next-line no-console
  console.log(
    `[package-jobs] job=${jobId} process exit_code=${exitCode} duration_s=${durationSeconds}` +
      (cancelledByOperator ? ` cancelled_by_operator=true${cancelledPidMissing ? " pid_missing=true" : ""}` : ""),
  );
  if (!skipTerminalResult) {
    if (cancelledByOperator) {
      await postResult({
        job_id: jobId,
        agent_id: agentId,
        state: "cancelled",
        exit_code: exitCode,
        duration_seconds: durationSeconds,
        cancelled: true,
        reason: cancelledPidMissing ? "job_pid_not_found" : "cancelled_by_operator",
      });
    } else {
      await postResult({
        job_id: jobId,
        agent_id: agentId,
        state: exitCode === 0 ? "succeeded" : "failed",
        exit_code: exitCode,
        duration_seconds: durationSeconds,
        cancelled: false,
        reason: exitCode === 0 ? null : "non_zero_exit",
      });
    }
  }

  return { exitCode, extractRoot, sha256: expectedSha || null, reuseKey, cancelled: cancelledByOperator };
}

module.exports = {
  runPackageCommandJob,
  fetchBinary,
  fetchJson,
  downloadToFile,
  sha256Hex,
  s3TreeReuseKey,
  isSafeS3TreeObjectName,
  objectUrlFromManifestUrl,
  resolvePackageJobWorkBase,
  ensurePackageJobWorkRoot,
  createProgressReporter,
  isProcessAlive,
  formatBytes,
  materializeS3Tree,
  downloadWithRetry,
  isRetryableTransferError,
  isCancelledByOperatorError,
};
