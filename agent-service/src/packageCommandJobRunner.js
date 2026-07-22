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

function fetchBinary(urlString, timeoutMs, bearerToken) {
  const u = new URL(urlString);
  if (u.protocol === "file:") {
    const fp = path.normalize(path.fileURLToPath(u.href));
    return fs.promises.readFile(fp);
  }
  const lib = u.protocol === "https:" ? https : http;
  const headers = {};
  if (bearerToken && (u.protocol === "https:" || u.protocol === "http:")) {
    headers.Authorization = `Bearer ${bearerToken}`;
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
          return fetchBinary(new URL(loc, u).toString(), timeoutMs, bearerToken).then(resolve).catch(reject);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`download_http_${res.statusCode}`));
        }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve(Buffer.concat(chunks)));
      },
    );
    req.on("error", reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error("download_timeout")));
    req.end();
  });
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
 * @param {boolean} [opts.skipTerminalResult] - do not POST final /result (parent recipe owns terminal state)
 * @param {string|null} [opts.reuseExtractRoot] - skip download/extract; use this dir (recipe cache)
 */
async function runPackageCommandJob(opts) {
  const job = opts.job;
  const agentId = opts.agentId;
  const base = String(opts.controlPlaneBaseUrl || "").replace(/\/+$/, "");
  const token = opts.controlToken;
  const timeoutMs = Number(opts.timeoutMs || 30000);
  const requestJson = opts.requestJson;
  const localUiBridge = opts.localUiBridge || null;
  const skipUserApproval = Boolean(opts.skipUserApproval);
  const skipTerminalResult = Boolean(opts.skipTerminalResult);
  const reuseExtractRoot = opts.reuseExtractRoot ? String(opts.reuseExtractRoot) : null;
  const shouldRun = !(job.entry && job.entry.run === false);

  const jobId = job.job_id;
  async function postResult(body) {
    if (skipTerminalResult) return;
    await postJson(
      requestJson,
      `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/result`,
      token,
      body,
      timeoutMs,
    );
  }
  // eslint-disable-next-line no-console
  console.log(`[package-jobs] run start job=${jobId} ref=${job.command_ref || ""} agent=${agentId}`);
  const policy = job.policy && typeof job.policy === "object" ? job.policy : {};
  if (policy.require_user_approval && !skipUserApproval) {
    await postJson(requestJson, `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/state`, token, {
      job_id: jobId,
      agent_id: agentId,
      state: "awaiting_user",
      ts: new Date().toISOString(),
      detail: { reason: "awaiting_agent_ui" },
    }, timeoutMs);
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
    const decision = await localUiBridge.waitForPackageJobApproval(job, approvalTimeoutMs);
    if (decision === "timeout") {
      if (autoAcceptOnTimeout) {
        // eslint-disable-next-line no-console
        console.log(
          `[package-jobs] job=${jobId} approval timed out after ${Math.floor(approvalTimeoutMs / 1000)}s — auto-accepting`,
        );
        await postJson(requestJson, `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/state`, token, {
          job_id: jobId,
          agent_id: agentId,
          state: "awaiting_user",
          ts: new Date().toISOString(),
          detail: { reason: "approval_auto_accepted", timeout_seconds: Math.floor(approvalTimeoutMs / 1000) },
        }, timeoutMs);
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
      await postResult({
        job_id: jobId,
        agent_id: agentId,
        state: "deferred",
        exit_code: null,
        duration_seconds: 0,
        cancelled: false,
        reason: "deferred_in_agent_ui",
      });
      return { deferred: true };
    }
    // approve → continue
  }

  const t0 = Date.now();
  const artifact = job.package && job.package.artifact ? job.package.artifact : {};
  const expectedSha = String(artifact.sha256 || "").toLowerCase().trim();

  let extractRoot;
  if (reuseExtractRoot && fs.existsSync(reuseExtractRoot)) {
    extractRoot = reuseExtractRoot;
    // eslint-disable-next-line no-console
    console.log(`[package-jobs] job=${jobId} reusing extract ${extractRoot}`);
    await postJson(requestJson, `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/state`, token, {
      job_id: jobId,
      agent_id: agentId,
      state: "running",
      ts: new Date().toISOString(),
      detail: { reuse_extract: true },
    }, timeoutMs);
  } else {
    await postJson(requestJson, `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/state`, token, {
      job_id: jobId,
      agent_id: agentId,
      state: "downloading",
      ts: new Date().toISOString(),
    }, timeoutMs);

    const urlStr = resolveArtifactDownloadUrl(String(artifact.url || ""), agentId);
    if (!urlStr || !expectedSha) throw new Error("missing_artifact");

    const zipBuf = await fetchBinary(urlStr, Math.max(timeoutMs, 120000), token);
    // eslint-disable-next-line no-console
    console.log(`[package-jobs] job=${jobId} downloaded ${zipBuf.length} bytes from ${urlStr.slice(0, 80)}${urlStr.length > 80 ? "…" : ""}`);
    const gotSha = sha256Hex(zipBuf);
    if (gotSha !== expectedSha) {
      await postResult({
        job_id: jobId,
        agent_id: agentId,
        state: "failed",
        exit_code: null,
        duration_seconds: Math.floor((Date.now() - t0) / 1000),
        cancelled: false,
        reason: "sha256_mismatch",
      });
      return { failed: true, reason: "sha256_mismatch" };
    }

    const workBase = resolvePackageJobWorkBase(opts.workDir);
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
    const pkgKey = String((job.package && job.package.package_key) || "pkg").replace(/[^\w.\-]+/g, "_");
    extractRoot = path.join(workRoot, "versions", pkgKey || "pkg");
    await fs.promises.rm(extractRoot, { recursive: true, force: true });
    await fs.promises.mkdir(extractRoot, { recursive: true });

    const zip = new AdmZip(zipBuf);
    zip.extractAllTo(extractRoot, true);
    // eslint-disable-next-line no-console
    console.log(`[package-jobs] job=${jobId} extracted to ${extractRoot}`);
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
    return { exitCode: 0, extractRoot, sha256: expectedSha };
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
    return { failed: true, reason: "entry_missing", extractRoot, sha256: expectedSha };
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
    return { failed: true, reason: "entry_missing", extractRoot, sha256: expectedSha };
  }

  await postJson(requestJson, `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/state`, token, {
    job_id: jobId,
    agent_id: agentId,
    state: "running",
    ts: new Date().toISOString(),
  }, timeoutMs);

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
    await postJson(requestJson, `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/logs`, token, {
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
  const exitCode = await new Promise((resolve) => {
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      clearInterval(livenessTimer);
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
      if (timedOut) {
        finish(124);
        return;
      }
      finish(code == null ? 1 : code);
    });
  });

  const durationSeconds = Math.floor((Date.now() - t0) / 1000);
  // eslint-disable-next-line no-console
  console.log(`[package-jobs] job=${jobId} process exit_code=${exitCode} duration_s=${durationSeconds}`);
  if (!skipTerminalResult) {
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

  return { exitCode, extractRoot, sha256: expectedSha };
}

module.exports = {
  runPackageCommandJob,
  fetchBinary,
  sha256Hex,
  resolvePackageJobWorkBase,
  ensurePackageJobWorkRoot,
};
