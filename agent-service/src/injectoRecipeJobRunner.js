/**
 * Execute injecto_recipe jobs: one user approval, then ordered steps
 * (package_command materialize/run or registry_set via session helper).
 */
const { runPackageCommandJob } = require("./packageCommandJobRunner");

async function postJson(requestJson, url, token, body, timeoutMs) {
  return requestJson("POST", url, token, body, timeoutMs);
}

async function runInjectoRecipeJob(opts) {
  const job = opts.job;
  const agentId = opts.agentId;
  const base = String(opts.controlPlaneBaseUrl || "").replace(/\/+$/, "");
  const token = opts.controlToken;
  const requestJson = opts.requestJson;
  const timeoutMs = opts.timeoutMs || 120000;
  const localUiBridge = opts.localUiBridge;
  const sessionTaskBridge = opts.sessionTaskBridge;
  const workDir = opts.workDir;

  const jobId = job && job.job_id ? String(job.job_id) : "";
  if (!jobId) throw new Error("job_id_required");

  const policy = job.policy && typeof job.policy === "object" ? job.policy : {};
  const requireApproval = Boolean(policy.require_user_approval);
  const approvalTimeoutSec =
    policy.user_approval_timeout_seconds != null ? Number(policy.user_approval_timeout_seconds) : 600;
  const approvalTimeoutMs = Math.max(5000, approvalTimeoutSec * 1000);
  const autoAcceptOnTimeout = policy.user_approval_auto_accept_on_timeout !== false;

  const steps = Array.isArray(job.steps) ? job.steps : [];
  const enabledSteps = steps.filter((s) => s && s.enabled !== false);

  await postJson(
    requestJson,
    `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/state`,
    token,
    {
      job_id: jobId,
      agent_id: agentId,
      state: requireApproval ? "awaiting_user" : "running",
      ts: new Date().toISOString(),
      detail: { recipe_steps: enabledSteps.length },
    },
    timeoutMs,
  );

  if (requireApproval && localUiBridge) {
    const decision = await localUiBridge.waitForPackageJobApproval(
      {
        ...job,
        command_ref: job.command_ref || "injecto_recipe",
        policy,
      },
      approvalTimeoutMs,
    );
    if (decision === "timeout") {
      if (!autoAcceptOnTimeout) {
        await postJson(
          requestJson,
          `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/result`,
          token,
          {
            job_id: jobId,
            agent_id: agentId,
            state: "failed",
            exit_code: null,
            duration_seconds: Math.floor(approvalTimeoutMs / 1000),
            cancelled: false,
            reason: "approval_timeout",
          },
          timeoutMs,
        );
        return { failed: true, reason: "approval_timeout" };
      }
    } else if (decision === "cancel") {
      await postJson(
        requestJson,
        `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/result`,
        token,
        {
          job_id: jobId,
          agent_id: agentId,
          state: "user_rejected",
          exit_code: null,
          duration_seconds: 0,
          cancelled: true,
          reason: "user_rejected_in_agent_ui",
        },
        timeoutMs,
      );
      return { user_rejected: true };
    } else if (decision === "defer") {
      await postJson(
        requestJson,
        `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/result`,
        token,
        {
          job_id: jobId,
          agent_id: agentId,
          state: "deferred",
          exit_code: null,
          duration_seconds: 0,
          cancelled: false,
          reason: "deferred_in_agent_ui",
        },
        timeoutMs,
      );
      return { deferred: true };
    }
  }

  const t0 = Date.now();
  const stepResults = [];
  /** @type {Map<string, string>} sha256 -> extractRoot */
  const extractBySha = new Map();

  for (let i = 0; i < enabledSteps.length; i++) {
    const step = enabledSteps[i];
    const stepId = String(step.id || `step-${i}`);
    const op = String(step.op || "").trim();

    await postJson(
      requestJson,
      `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/state`,
      token,
      {
        job_id: jobId,
        agent_id: agentId,
        state: "running",
        ts: new Date().toISOString(),
        detail: { step_id: stepId, step_index: i, op, status: "started" },
      },
      timeoutMs,
    );

    try {
      if (op === "package_command") {
        const artifact =
          step.package && step.package.artifact && typeof step.package.artifact === "object"
            ? step.package.artifact
            : {};
        const sha = String(artifact.sha256 || "").toLowerCase().trim();
        const reuseExtractRoot = sha && extractBySha.has(sha) ? extractBySha.get(sha) : null;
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
          controlToken: token,
          requestJson,
          timeoutMs,
          localUiBridge: null,
          workDir,
          skipUserApproval: true,
          skipTerminalResult: true,
          reuseExtractRoot,
        });
        if (result && result.extractRoot && sha) {
          extractBySha.set(sha, result.extractRoot);
        }
        if (result && (result.failed || result.user_rejected || (result.exitCode != null && result.exitCode !== 0))) {
          stepResults.push({ step_id: stepId, ok: false, result });
          await postJson(
            requestJson,
            `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/result`,
            token,
            {
              job_id: jobId,
              agent_id: agentId,
              state: "failed",
              exit_code: result.exitCode != null ? result.exitCode : 1,
              duration_seconds: Math.floor((Date.now() - t0) / 1000),
              cancelled: false,
              reason: `step_failed:${stepId}`,
              detail: { step_results: stepResults },
            },
            timeoutMs,
          );
          return { failed: true, step_id: stepId, result };
        }
        stepResults.push({ step_id: stepId, ok: true, result });
      } else if (op === "registry_set") {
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
          stepResults.push({ step_id: stepId, ok: false, result: ack });
          await postJson(
            requestJson,
            `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/result`,
            token,
            {
              job_id: jobId,
              agent_id: agentId,
              state: "failed",
              exit_code: 1,
              duration_seconds: Math.floor((Date.now() - t0) / 1000),
              cancelled: false,
              reason: `registry_step_failed:${stepId}`,
              detail: { step_results: stepResults, ack },
            },
            timeoutMs,
          );
          return { failed: true, step_id: stepId, result: ack };
        }
        stepResults.push({ step_id: stepId, ok: true, result: ack });
      } else {
        throw new Error(`unknown_step_op:${op}`);
      }
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      stepResults.push({ step_id: stepId, ok: false, error: msg });
      await postJson(
        requestJson,
        `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/result`,
        token,
        {
          job_id: jobId,
          agent_id: agentId,
          state: "failed",
          exit_code: 1,
          duration_seconds: Math.floor((Date.now() - t0) / 1000),
          cancelled: false,
          reason: `step_error:${stepId}`,
          detail: { step_results: stepResults, error: msg },
        },
        timeoutMs,
      );
      return { failed: true, step_id: stepId, error: msg };
    }
  }

  await postJson(
    requestJson,
    `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/result`,
    token,
    {
      job_id: jobId,
      agent_id: agentId,
      state: "succeeded",
      exit_code: 0,
      duration_seconds: Math.floor((Date.now() - t0) / 1000),
      cancelled: false,
      reason: null,
      detail: { step_results: stepResults },
    },
    timeoutMs,
  );
  return { exitCode: 0, step_results: stepResults };
}

module.exports = { runInjectoRecipeJob };
