const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const PM2_WIN_BIN_DIR = "C:\\pm2\\npm";
const PM2_WIN_HOME = "C:\\pm2\\home";

function resolvePm2Cmd() {
  if (process.platform === "win32") {
    const cmd = path.join(PM2_WIN_BIN_DIR, "pm2.cmd");
    if (fs.existsSync(cmd)) return cmd;
  }
  return "pm2";
}

function buildPm2Env() {
  const env = { ...process.env };
  if (process.platform === "win32") {
    if (env.Path && !env.Path.includes(PM2_WIN_BIN_DIR)) {
      env.Path = `${PM2_WIN_BIN_DIR};${env.Path}`;
    }
    env.PM2_HOME = PM2_WIN_HOME;
  }
  return env;
}

async function postJson(requestJson, url, token, body, timeoutMs) {
  return requestJson("POST", url, token, body, timeoutMs);
}

/**
 * Run pm2 restart|stop for a service instance job from control-plane.
 */
async function runPm2ServiceActionJob(opts) {
  const job = opts.job;
  const agentId = opts.agentId;
  const base = String(opts.controlPlaneBaseUrl || "").replace(/\/+$/, "");
  const token = opts.controlToken;
  const timeoutMs = Number(opts.timeoutMs || 30000);
  const requestJson = opts.requestJson;

  const jobId = job.job_id;
  const action = String(job.action || "").trim().toLowerCase();
  const pm2Name = String(job.pm2_name || "").trim();
  if (action !== "restart" && action !== "stop") throw new Error("invalid_pm2_action");
  if (!pm2Name) throw new Error("missing_pm2_name");

  const t0 = Date.now();
  // eslint-disable-next-line no-console
  console.log(`[pm2-jobs] run start job=${jobId} action=${action} pm2=${pm2Name} agent=${agentId}`);

  await postJson(requestJson, `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/state`, token, {
    job_id: jobId,
    agent_id: agentId,
    state: "running",
    ts: new Date().toISOString(),
  }, timeoutMs);

  const pm2Cmd = resolvePm2Cmd();
  const pm2Args = [action, pm2Name];
  const jobTimeoutMs = Math.max(30_000, Math.min(Number(job.timeout_seconds || 120) * 1000, 600_000));

  let seq = 0;
  async function pushLog(stream, text) {
    seq += 1;
    const chunk = String(text || "");
    if (chunk) {
      const tag = stream === "stderr" ? "stderr" : "stdout";
      // eslint-disable-next-line no-console
      console.log(`[pm2-jobs] job=${jobId} ${tag}: ${chunk.replace(/\r?\n$/, "")}`);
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

  const exitCode = await new Promise((resolve) => {
    const child = spawn(pm2Cmd, pm2Args, {
      env: buildPm2Env(),
      windowsHide: true,
    });
    pushLog("stdout", `[agent] pm2 ${pm2Args.join(" ")} pid=${child.pid || "?"}\n`).catch(() => {});

    const killTimer = setTimeout(() => {
      pushLog("stderr", `[agent] pm2 action timed out after ${jobTimeoutMs}ms\n`).catch(() => {});
      try {
        child.kill("SIGTERM");
      } catch (_) {
        /* ignore */
      }
    }, jobTimeoutMs);

    child.stdout.on("data", (d) => {
      pushLog("stdout", d.toString("utf8")).catch(() => {});
    });
    child.stderr.on("data", (d) => {
      pushLog("stderr", d.toString("utf8")).catch(() => {});
    });
    child.on("error", (err) => {
      clearTimeout(killTimer);
      pushLog("stderr", err.message || String(err)).catch(() => {});
      resolve(1);
    });
    child.on("close", (code) => {
      clearTimeout(killTimer);
      resolve(code == null ? 1 : code);
    });
  });

  let saveCode = 0;
  if (exitCode === 0) {
    saveCode = await new Promise((resolve) => {
      const child = spawn(pm2Cmd, ["save"], { env: buildPm2Env(), windowsHide: true });
      child.on("error", () => resolve(1));
      child.on("close", (code) => resolve(code == null ? 1 : code));
    });
    if (saveCode !== 0) {
      await pushLog("stderr", `[agent] pm2 save exited ${saveCode}\n`);
    }
  }

  const durationSeconds = Math.floor((Date.now() - t0) / 1000);
  const failed = exitCode !== 0 || saveCode !== 0;
  // eslint-disable-next-line no-console
  console.log(`[pm2-jobs] job=${jobId} exit_code=${exitCode} save_code=${saveCode} duration_s=${durationSeconds}`);

  await postJson(requestJson, `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/result`, token, {
    job_id: jobId,
    agent_id: agentId,
    state: failed ? "failed" : "succeeded",
    exit_code: failed ? (exitCode || saveCode) : 0,
    duration_seconds: durationSeconds,
    cancelled: false,
    reason: failed ? "pm2_action_failed" : null,
  }, timeoutMs);

  return { exitCode: failed ? 1 : 0 };
}

module.exports = { runPm2ServiceActionJob, resolvePm2Cmd };
