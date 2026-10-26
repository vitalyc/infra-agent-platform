/**
 * Execute injecto_recipe jobs: one user approval, then ordered steps
 * (package_command materialize/run or registry_set via session helper).
 */
const { runPackageCommandJob, s3TreeReuseKey } = require("./packageCommandJobRunner");

async function postJson(requestJson, url, token, body, timeoutMs) {
  return requestJson("POST", url, token, body, timeoutMs);
}

async function postJsonWithRetry(requestJson, url, token, body, timeoutMs, attempts = 4) {
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    try {
      return await postJson(requestJson, url, token, body, timeoutMs);
    } catch (e) {
      lastErr = e;
      const msg = e && e.message ? String(e.message) : String(e);
      const retryable =
        e && (e.statusCode === 401 || e.statusCode === 502 || e.statusCode === 503)
          ? true
          : /ECONNRESET|ECONNREFUSED|ETIMEDOUT|timeout|socket hang up|http 401/i.test(msg);
      if (!retryable || i === attempts - 1) throw e;
      const waitMs = Math.min(8000, 400 * 2 ** i);
      // eslint-disable-next-line no-console
      console.warn(
        `[injecto-recipe] retry ${i + 1}/${attempts - 1} after ${waitMs}ms (${msg.slice(0, 120)})`,
      );
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }
  throw lastErr;
}

function isDownloadOnlyStep(step) {
  if (!step || String(step.op || "").trim() !== "package_command") return false;
  return Boolean(step.entry && step.entry.run === false);
}

function recipeStepReuseKey(step) {
  const artifact =
    step && step.package && step.package.artifact && typeof step.package.artifact === "object"
      ? step.package.artifact
      : {};
  const kind = String(artifact.kind || "zip").trim() || "zip";
  if (kind === "s3_tree") return s3TreeReuseKey(artifact);
  return String(artifact.sha256 || "").toLowerCase().trim() || null;
}

function formatStepLabel(step) {
  const op = String((step && step.op) || "").trim();
  const ref = String((step && step.command_ref) || "").trim();
  const pkgKey =
    step && step.package && step.package.package_key ? String(step.package.package_key).trim() : "";
  const run = !(step && step.entry && step.entry.run === false);
  const rel =
    step && step.entry && step.entry.relative_path != null
      ? String(step.entry.relative_path).replace(/\\/g, "/").trim()
      : "";
  const artifact =
    step && step.package && step.package.artifact && typeof step.package.artifact === "object"
      ? step.package.artifact
      : {};
  const source = artifact.source != null ? String(artifact.source).trim() : "";
  const artName = artifact.name != null ? String(artifact.name).trim() : "";

  if (op === "registry_set") {
    const keys =
      step && step.values && typeof step.values === "object" ? Object.keys(step.values) : [];
    return keys.length ? `Registry set (${keys.slice(0, 4).join(", ")})` : "Registry set";
  }

  if (!run || /\/download$/i.test(ref) || (rel === "." && !run)) {
    const name =
      artName ||
      pkgKey ||
      ref.replace(/\/download$/i, "") ||
      "?";
    if (source === "model" || /^model:/i.test(pkgKey) || /^model\//i.test(ref)) {
      return `Download model: ${String(name).replace(/^model:/, "")}`;
    }
    if (source === "script_upload" || /^script-upload:/i.test(pkgKey) || /^script-upload\//i.test(ref)) {
      const file = rel && rel !== "." ? rel : artName || name;
      return `Download file: ${file}`;
    }
    if (source === "catalog") {
      return `Download catalog: ${artName || name}`;
    }
    const artKind = artifact.kind != null ? String(artifact.kind).trim() : "";
    if (source === "installator_version" || artKind === "s3_tree") {
      return `Download version: ${String(name).replace(/^model:/, "")}`;
    }
    const catalogKey = pkgKey || name;
    return `Download package: ${catalogKey}`;
  }

  if (/InjectoSetup/i.test(rel) || /InjectoSetup/i.test(ref)) {
    return `Install InjectoSetup: ${pkgKey || "?"}`;
  }

  if (rel && rel !== ".") {
    if (source === "script_upload" || /^script-upload:/i.test(pkgKey)) {
      return `Run ${rel}`;
    }
    if (source === "catalog") {
      return `Run ${rel} (${artName || pkgKey || "catalog"})`;
    }
    return pkgKey ? `Run ${rel} (${pkgKey})` : `Run ${rel}`;
  }

  return ref || pkgKey || String((step && step.id) || "step");
}

/**
 * Build operator-facing approval text for an injecto_recipe assignment.
 * @returns {{ title: string, description: string, approval_steps: string[], can_prepare: boolean, counts: { downloads: number, runs: number, registry: number } }}
 */
function buildRecipeApprovalSummary(job, opts) {
  const prepared = Boolean(opts && opts.prepared);
  const j = job && typeof job === "object" ? job : {};
  const steps = Array.isArray(j.steps) ? j.steps.filter((s) => s && s.enabled !== false) : [];
  const recipeName = String(j.recipe_name || "").trim() || "Injecto install recipe";
  const approval_steps = steps.map((s, i) => `${i + 1}. ${formatStepLabel(s)}`);
  let downloads = 0;
  let runs = 0;
  let registry = 0;
  for (const s of steps) {
    const op = String(s.op || "").trim();
    if (op === "registry_set") {
      registry += 1;
      continue;
    }
    if (op === "package_command") {
      if (isDownloadOnlyStep(s)) downloads += 1;
      else runs += 1;
    }
  }
  const counts = { downloads, runs, registry };
  const can_prepare = !prepared && downloads > 0;
  const header = prepared
    ? `Prepared — downloads done. Approve to run remaining steps.`
    : `${recipeName} · ${downloads} download(s), ${runs} run(s)${registry ? `, ${registry} registry` : ""}`;
  const description = [header, "", ...approval_steps].join("\n");
  const title = prepared
    ? `Prepared: ${recipeName}`
    : String(
        (j.policy &&
          j.policy.user_approval_prompt &&
          j.policy.user_approval_prompt.title) ||
          recipeName,
      ).trim() || recipeName;
  return { title, description, approval_steps, can_prepare, counts };
}

function slimStepResult(stepId, ok, result, error) {
  const out = { step_id: stepId, ok: Boolean(ok) };
  if (error) out.error = String(error);
  if (!result || typeof result !== "object") return out;
  if (result.exitCode != null) out.exit_code = result.exitCode;
  if (result.extractRoot) out.extract_root = String(result.extractRoot);
  if (result.reason) out.reason = String(result.reason);
  if (result.failed) out.failed = true;
  if (result.cancelled) out.cancelled = true;
  return out;
}

function buildApprovalJobPayload(job, summary, prepared) {
  const policy = job.policy && typeof job.policy === "object" ? { ...job.policy } : {};
  const prevPrompt =
    policy.user_approval_prompt && typeof policy.user_approval_prompt === "object"
      ? policy.user_approval_prompt
      : {};
  policy.user_approval_prompt = {
    ...prevPrompt,
    title: summary.title,
    description: summary.description,
  };
  return {
    ...job,
    type: "injecto_recipe",
    command_ref: job.command_ref || "injecto_recipe",
    policy,
    approval_steps: summary.approval_steps,
    can_prepare: summary.can_prepare,
    prepared: Boolean(prepared),
  };
}

async function runInjectoRecipeJob(opts) {
  const job = opts.job;
  const agentId = opts.agentId;
  const base = String(opts.controlPlaneBaseUrl || "").replace(/\/+$/, "");
  const requestJson = opts.requestJson;
  const timeoutMs = opts.timeoutMs || 120000;
  const localUiBridge = opts.localUiBridge;
  const sessionTaskBridge = opts.sessionTaskBridge;
  const workDir = opts.workDir;
  // Forwarded to each package_command sub-step's download/retry logic — see packageCommandJobRunner.
  const downloadMaxAttempts = opts.downloadMaxAttempts;
  const downloadRetryBaseMs = opts.downloadRetryBaseMs;
  // Operator cancel support (see cancelSignal.js): raced against this recipe's own approval wait
  // below, checked between steps, and forwarded into each package_command sub-step so a cancel
  // during a step's own spawned process is honored too.
  const cancelSignal = opts.cancelSignal || null;
  // Prefer live token getter when parent may rotate control_token mid-job (heartbeat / re-enroll).
  const getToken =
    typeof opts.getControlToken === "function"
      ? opts.getControlToken
      : () => opts.controlToken;

  const jobId = job && job.job_id ? String(job.job_id) : "";
  if (!jobId) throw new Error("job_id_required");

  const policy = job.policy && typeof job.policy === "object" ? job.policy : {};
  // agent-ui is Windows-only; forceUserApproval keeps unit tests portable across CI OS.
  const requireApproval =
    Boolean(policy.require_user_approval) &&
    (process.platform === "win32" || Boolean(opts.forceUserApproval));
  if (Boolean(policy.require_user_approval) && !requireApproval) {
    // eslint-disable-next-line no-console
    console.log(
      `[injecto-recipe] job=${jobId} skip require_user_approval on ${process.platform} (agent-ui is Windows-only)`,
    );
  }
  const approvalTimeoutSec =
    policy.user_approval_timeout_seconds != null ? Number(policy.user_approval_timeout_seconds) : 600;
  const approvalTimeoutMs = Math.max(5000, approvalTimeoutSec * 1000);
  const autoAcceptOnTimeout = policy.user_approval_auto_accept_on_timeout !== false;

  const steps = Array.isArray(job.steps) ? job.steps : [];
  const enabledSteps = steps.filter((s) => s && s.enabled !== false);
  const recipeName = String(job.recipe_name || "").trim() || "no name";

  let logSeq = 0;
  async function pushLog(text) {
    logSeq += 1;
    const line = String(text || "");
    // eslint-disable-next-line no-console
    console.log(`[injecto-recipe] job=${jobId} log: ${line.replace(/\r?\n$/, "")}`);
    await postJsonWithRetry(
      requestJson,
      `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/logs`,
      getToken(),
      {
        job_id: jobId,
        agent_id: agentId,
        stream: "stdout",
        seq: logSeq,
        encoding: "utf8",
        text: line.endsWith("\n") ? line : `${line}\n`,
        ts: new Date().toISOString(),
      },
      timeoutMs,
      3,
    );
  }

  async function postState(state, detail) {
    await postJsonWithRetry(
      requestJson,
      `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/state`,
      getToken(),
      {
        job_id: jobId,
        agent_id: agentId,
        state,
        ts: new Date().toISOString(),
        detail: detail && typeof detail === "object" ? detail : {},
      },
      timeoutMs,
      3,
    );
  }

  async function postResult(body) {
    await postJsonWithRetry(
      requestJson,
      `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/result`,
      getToken(),
      body,
      timeoutMs,
      5,
    );
  }

  /** Requeues the recipe job on control-plane instead of ending it — see packageCommandJobRunner's postDefer. */
  async function postDefer(minutes) {
    await postJsonWithRetry(
      requestJson,
      `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/defer`,
      getToken(),
      { job_id: jobId, agent_id: agentId, minutes },
      timeoutMs,
      5,
    );
  }
  const deferDefaultMinutes = opts.deferDefaultMinutes != null ? Number(opts.deferDefaultMinutes) : 10;

  // eslint-disable-next-line no-console
  console.log(
    `[injecto-recipe] run start job=${jobId} agent=${agentId} steps=${enabledSteps.length} workDir=${workDir || "(default)"}`,
  );

  const t0 = Date.now();
  const stepResults = [];
  /** @type {Map<string, string>} reuseKey (sha or source:name) -> extractRoot */
  const extractByKey = new Map();
  /** Step ids already materialized during Prepare (skip on full run). */
  const preparedDownloadIds = new Set();

  async function waitApprovalDecision(prepared) {
    if (!requireApproval || !localUiBridge) return "approve";
    const summary = buildRecipeApprovalSummary(job, { prepared });
    const approvalJob = buildApprovalJobPayload(job, summary, prepared);
    await postState("awaiting_user", {
      recipe_steps: enabledSteps.length,
      phase: prepared ? "prepared" : "approval",
      can_prepare: summary.can_prepare,
    });
    const approvalPromise = localUiBridge.waitForPackageJobApproval(approvalJob, approvalTimeoutMs);
    const decision = cancelSignal
      ? await Promise.race([approvalPromise, cancelSignal.waitForCancel(jobId).then(() => "operator_cancel")])
      : await approvalPromise;
    return decision;
  }

  async function handleNonApproveDecision(decision) {
    if (decision === "operator_cancel") {
      localUiBridge.cancelForOperator(jobId);
      await postResult({
        job_id: jobId,
        agent_id: agentId,
        state: "cancelled",
        exit_code: null,
        duration_seconds: Math.floor((Date.now() - t0) / 1000),
        cancelled: true,
        reason: "cancelled_by_operator",
        detail: { step_results: stepResults },
      });
      return { cancelled: true, reason: "cancelled_by_operator" };
    }
    if (decision === "timeout") {
      if (!autoAcceptOnTimeout) {
        await postResult({
          job_id: jobId,
          agent_id: agentId,
          state: "failed",
          exit_code: null,
          duration_seconds: Math.floor(approvalTimeoutMs / 1000),
          cancelled: false,
          reason: "approval_timeout",
          detail: { step_results: stepResults },
        });
        return { failed: true, reason: "approval_timeout" };
      }
      return null; // treat as approve
    }
    if (decision === "cancel") {
      await postResult({
        job_id: jobId,
        agent_id: agentId,
        state: "user_rejected",
        exit_code: null,
        duration_seconds: Math.floor((Date.now() - t0) / 1000),
        cancelled: true,
        reason: "user_rejected_in_agent_ui",
        detail: { step_results: stepResults },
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
      console.log(`[injecto-recipe] job=${jobId} deferred by operator via agent-ui for ${minutes}m`);
      return { deferred: true, minutes };
    }
    return null;
  }

  async function runOnePackageStep(step, index, { skipIfPrepared }) {
    const stepId = String(step.id || `step-${index}`);
    const stepNo = index + 1;
    const label = formatStepLabel(step);
    const downloadOnly = isDownloadOnlyStep(step);

    if (skipIfPrepared && downloadOnly && preparedDownloadIds.has(stepId)) {
      await pushLog(`${stepNo}: ${label} - skip (already prepared)`);
      stepResults.push({ step_id: stepId, ok: true, skipped: true, reason: "already_prepared" });
      return { ok: true, skipped: true };
    }

    if (cancelSignal && cancelSignal.isCancelled(jobId)) {
      await pushLog(`${stepNo}: ${label} - cancelled before start`);
      await postResult({
        job_id: jobId,
        agent_id: agentId,
        state: "cancelled",
        exit_code: null,
        duration_seconds: Math.floor((Date.now() - t0) / 1000),
        cancelled: true,
        reason: "cancelled_by_operator",
        detail: { step_results: stepResults },
      });
      return { cancelled: true, step_id: stepId, reason: "cancelled_by_operator" };
    }

    await postState("running", {
      step_id: stepId,
      step_index: index,
      op: "package_command",
      status: "started",
      phase: downloadOnly ? "download" : "run",
    });
    await pushLog(`${stepNo}: ${label} - start`);

    const reuseKey = recipeStepReuseKey(step);
    const reuseExtractRoot = reuseKey && extractByKey.has(reuseKey) ? extractByKey.get(reuseKey) : null;
    if (reuseExtractRoot) {
      // eslint-disable-next-line no-console
      console.log(
        `[injecto-recipe] job=${jobId} step=${stepId} reusing extract ${reuseExtractRoot} key=${reuseKey}`,
      );
    }
    const stepJob = {
      job_id: jobId,
      type: "package_command",
      command_ref: step.command_ref || stepId,
      package: step.package,
      entry: {
        ...(step.entry && typeof step.entry === "object" ? step.entry : {}),
        argv_extra: Array.isArray(step.argv_extra)
          ? step.argv_extra.map(String)
          : step.entry && Array.isArray(step.entry.argv_extra)
            ? step.entry.argv_extra.map(String)
            : [],
        run: step.entry && step.entry.run === false ? false : true,
      },
      policy: { require_user_approval: false },
      timeout_seconds: step.timeout_seconds != null ? Number(step.timeout_seconds) : job.timeout_seconds,
    };
    const result = await runPackageCommandJob({
      job: stepJob,
      agentId,
      controlPlaneBaseUrl: base,
      controlToken: getToken(),
      getControlToken: getToken,
      requestJson,
      timeoutMs,
      localUiBridge: null,
      workDir,
      skipUserApproval: true,
      skipTerminalResult: true,
      skipStateUpdates: true,
      reuseExtractRoot,
      progressContext: { step_id: stepId, step_index: index, steps_total: enabledSteps.length },
      pushParentLog: pushLog,
      downloadMaxAttempts,
      downloadRetryBaseMs,
      cancelSignal,
    });
    const storeKey = (result && result.reuseKey) || reuseKey;
    if (result && result.extractRoot && storeKey) {
      extractByKey.set(storeKey, result.extractRoot);
    }
    if (result && result.cancelled) {
      stepResults.push(slimStepResult(stepId, false, result));
      await pushLog(`${stepNo}: ${label} - cancelled`);
      await postResult({
        job_id: jobId,
        agent_id: agentId,
        state: "cancelled",
        exit_code: result.exitCode != null ? result.exitCode : null,
        duration_seconds: Math.floor((Date.now() - t0) / 1000),
        cancelled: true,
        reason: "cancelled_by_operator",
        detail: { step_results: stepResults },
      });
      return { cancelled: true, step_id: stepId, result, reason: "cancelled_by_operator" };
    }
    if (result && (result.failed || result.user_rejected || (result.exitCode != null && result.exitCode !== 0))) {
      stepResults.push(slimStepResult(stepId, false, result));
      await pushLog(`${stepNo}: ${label} - failed`);
      await postResult({
        job_id: jobId,
        agent_id: agentId,
        state: "failed",
        exit_code: result.exitCode != null ? result.exitCode : 1,
        duration_seconds: Math.floor((Date.now() - t0) / 1000),
        cancelled: false,
        reason: `step_failed:${stepId}`,
        detail: { step_results: stepResults },
      });
      return { failed: true, step_id: stepId, result };
    }
    if (downloadOnly) preparedDownloadIds.add(stepId);
    stepResults.push(slimStepResult(stepId, true, result));
    await pushLog(`${stepNo}: ${label} - end`);
    return { ok: true, result };
  }

  async function runOneRegistryStep(step, index) {
    const stepId = String(step.id || `step-${index}`);
    const stepNo = index + 1;
    const label = formatStepLabel(step);

    if (cancelSignal && cancelSignal.isCancelled(jobId)) {
      await pushLog(`${stepNo}: ${label} - cancelled before start`);
      await postResult({
        job_id: jobId,
        agent_id: agentId,
        state: "cancelled",
        exit_code: null,
        duration_seconds: Math.floor((Date.now() - t0) / 1000),
        cancelled: true,
        reason: "cancelled_by_operator",
        detail: { step_results: stepResults },
      });
      return { cancelled: true, step_id: stepId, reason: "cancelled_by_operator" };
    }

    await postState("running", { step_id: stepId, step_index: index, op: "registry_set", status: "started" });
    await pushLog(`${stepNo}: ${label} - start`);
    if (!sessionTaskBridge) throw new Error("session_task_bridge_missing");
    const ack = await sessionTaskBridge.enqueue(
      {
        kind: "registry_set",
        hive: step.hive || "hkcu_injecto",
        values: step.values || {},
        job_id: jobId,
        step_id: stepId,
      },
      step.timeout_seconds != null ? Number(step.timeout_seconds) * 1000 : 120000,
    );
    if (!ack || !ack.ok) {
      stepResults.push(slimStepResult(stepId, false, ack));
      await pushLog(`${stepNo}: ${label} - failed`);
      await postResult({
        job_id: jobId,
        agent_id: agentId,
        state: "failed",
        exit_code: 1,
        duration_seconds: Math.floor((Date.now() - t0) / 1000),
        cancelled: false,
        reason: `registry_step_failed:${stepId}`,
        detail: { step_results: stepResults, ack },
      });
      return { failed: true, step_id: stepId, result: ack };
    }
    stepResults.push(slimStepResult(stepId, true, ack));
    await pushLog(`${stepNo}: ${label} - end`);
    return { ok: true };
  }

  async function runPrepareDownloads() {
    await postState("downloading", { phase: "prepare", recipe_steps: enabledSteps.length });
    await pushLog(`Prepare: downloading ${enabledSteps.filter(isDownloadOnlyStep).length} step(s)…`);
    for (let i = 0; i < enabledSteps.length; i++) {
      const step = enabledSteps[i];
      if (!isDownloadOnlyStep(step)) continue;
      try {
        const outcome = await runOnePackageStep(step, i, { skipIfPrepared: false });
        if (outcome.cancelled || outcome.failed) return outcome;
      } catch (e) {
        const stepId = String(step.id || `step-${i}`);
        const label = formatStepLabel(step);
        const msg = e && e.message ? e.message : String(e);
        stepResults.push(slimStepResult(stepId, false, null, msg));
        try {
          await pushLog(`${i + 1}: ${label} - failed (${msg})`);
        } catch (_) {
          /* ignore */
        }
        await postResult({
          job_id: jobId,
          agent_id: agentId,
          state: "failed",
          exit_code: 1,
          duration_seconds: Math.floor((Date.now() - t0) / 1000),
          cancelled: false,
          reason: `step_error:${stepId}`,
          detail: { step_results: stepResults, error: msg },
        });
        return { failed: true, step_id: stepId, error: msg };
      }
    }
    await pushLog("Prepare: downloads done.");
    return { ok: true };
  }

  async function runRemainingSteps({ skipPreparedDownloads }) {
    await postState("running", { recipe_steps: enabledSteps.length, phase: "execute" });
    await pushLog(`Start: ${recipeName}`);
    for (let i = 0; i < enabledSteps.length; i++) {
      const step = enabledSteps[i];
      const op = String(step.op || "").trim();
      try {
        // eslint-disable-next-line no-console
        console.log(
          `[injecto-recipe] job=${jobId} step=${step.id || i} (${i + 1}/${enabledSteps.length}) op=${op} ref=${step.command_ref || ""}`,
        );
        let outcome;
        if (op === "package_command") {
          outcome = await runOnePackageStep(step, i, { skipIfPrepared: skipPreparedDownloads });
        } else if (op === "registry_set") {
          outcome = await runOneRegistryStep(step, i);
        } else {
          throw new Error(`unknown_step_op:${op}`);
        }
        if (outcome.cancelled || outcome.failed) return outcome;
      } catch (e) {
        const stepId = String(step.id || `step-${i}`);
        const label = formatStepLabel(step);
        const msg = e && e.message ? e.message : String(e);
        stepResults.push(slimStepResult(stepId, false, null, msg));
        try {
          await pushLog(`${i + 1}: ${label} - failed (${msg})`);
        } catch (_) {
          /* ignore */
        }
        await postResult({
          job_id: jobId,
          agent_id: agentId,
          state: "failed",
          exit_code: 1,
          duration_seconds: Math.floor((Date.now() - t0) / 1000),
          cancelled: false,
          reason: `step_error:${stepId}`,
          detail: { step_results: stepResults, error: msg },
        });
        return { failed: true, step_id: stepId, error: msg };
      }
    }
    await pushLog("done.");
    await postResult({
      job_id: jobId,
      agent_id: agentId,
      state: "succeeded",
      exit_code: 0,
      duration_seconds: Math.floor((Date.now() - t0) / 1000),
      cancelled: false,
      reason: null,
      detail: { step_results: stepResults },
    });
    return { exitCode: 0, step_results: stepResults };
  }

  // --- Approval / Prepare gate ---
  let skipPreparedDownloads = false;
  {
    let decision = await waitApprovalDecision(false);
    let early = await handleNonApproveDecision(decision);
    if (early) return early;

    if (decision === "prepare") {
      const prep = await runPrepareDownloads();
      if (prep.cancelled || prep.failed) return prep;
      skipPreparedDownloads = true;
      decision = await waitApprovalDecision(true);
      early = await handleNonApproveDecision(decision);
      if (early) return early;
      // prepare is not valid on second prompt; treat unknown as approve if timeout auto-accept
    }
  }

  return runRemainingSteps({ skipPreparedDownloads });
}

module.exports = {
  runInjectoRecipeJob,
  formatStepLabel,
  buildRecipeApprovalSummary,
  isDownloadOnlyStep,
};
