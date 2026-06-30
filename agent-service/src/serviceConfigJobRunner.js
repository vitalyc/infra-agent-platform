async function postJson(requestJson, url, token, body, timeoutMs) {
  return requestJson("POST", url, token, body, timeoutMs);
}

/**
 * Write host-side service config overlay from a control-plane job.
 */
async function runServiceConfigUpdateJob(opts) {
  const job = opts.job;
  const agentId = opts.agentId;
  const base = String(opts.controlPlaneBaseUrl || "").replace(/\/+$/, "");
  const token = opts.controlToken;
  const timeoutMs = Number(opts.timeoutMs || 30000);
  const requestJson = opts.requestJson;
  const configStore = opts.configStore;

  const jobId = job.job_id;
  const scope = job.scope && typeof job.scope === "object" ? job.scope : {};
  const serviceType = String(scope.service_type || "").trim();
  const instanceKey = String(scope.instance_key || "").trim();
  const config = job.config && typeof job.config === "object" ? job.config : {};
  if (!serviceType || !instanceKey) throw new Error("service_scope_required");
  if (!configStore) throw new Error("config_store_required");

  const t0 = Date.now();
  // eslint-disable-next-line no-console
  console.log(`[service-config-jobs] run start job=${jobId} service=${serviceType} key=${instanceKey}`);

  await postJson(requestJson, `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/state`, token, {
    job_id: jobId,
    agent_id: agentId,
    state: "running",
    ts: new Date().toISOString(),
  }, timeoutMs);

  let seq = 0;
  async function pushLog(stream, text) {
    seq += 1;
    await postJson(requestJson, `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/logs`, token, {
      job_id: jobId,
      agent_id: agentId,
      stream,
      seq,
      encoding: "utf8",
      text: String(text || ""),
      ts: new Date().toISOString(),
    }, timeoutMs);
  }

  let failed = false;
  try {
    const written = await configStore.write(
      serviceType,
      instanceKey,
      {
        environment: config.environment,
        product: config.product,
        client: config.client,
        log_targets: config.log_targets,
        links: config.links,
      },
      config.updated_by || "portal",
    );
    await pushLog("stdout", `[agent] wrote service config ${configStore.getDir()}\n`);
    await pushLog("stdout", `${JSON.stringify(written, null, 2)}\n`);
  } catch (e) {
    failed = true;
    await pushLog("stderr", `${e && e.message ? e.message : String(e)}\n`);
  }

  const durationSeconds = Math.floor((Date.now() - t0) / 1000);
  await postJson(requestJson, `${base}/api/v1/jobs/${encodeURIComponent(jobId)}/result`, token, {
    job_id: jobId,
    agent_id: agentId,
    state: failed ? "failed" : "succeeded",
    exit_code: failed ? 1 : 0,
    duration_seconds: durationSeconds,
    cancelled: false,
    reason: failed ? "service_config_write_failed" : null,
  }, timeoutMs);

  return { exitCode: failed ? 1 : 0 };
}

module.exports = { runServiceConfigUpdateJob };
