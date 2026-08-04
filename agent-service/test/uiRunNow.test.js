/**
 * agent-ui's local "Run now" for a deferred job (Task #33 of the defer/requeue feature): a job
 * withheld by a defer's retry_after doesn't appear in control-plane's `pending_jobs` at all (that
 * IS what "not yet eligible" means), so it's otherwise invisible in the "Queued on control plane"
 * list — control-plane surfaces it separately via `deferred_jobs` on the assignments response, and
 * agent-service exposes both that list (as `deferred_package_jobs` on GET /v1/ui/pending-actions)
 * and a local proxy (POST /v1/ui/jobs/:id/run-now) that clears the snooze using this agent's own
 * control_token — so the operator doesn't have to wait out (or even remember) whatever delay they
 * picked.
 *
 * Spins up the real agent-service (src/server.js) against a stub control-plane, the same pattern
 * as orphanReconciliation.test.js.
 */
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");

/** Plain node:http GET/POST — avoids relying on global fetch() reaching a spawned sibling process. */
function httpJson(method, urlString, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlString);
    const payload = body != null ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request(
      {
        method,
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + (u.search || ""),
        headers: payload ? { "Content-Type": "application/json", "Content-Length": payload.length } : {},
      },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          let parsed = {};
          try {
            parsed = data ? JSON.parse(data) : {};
          } catch {
            parsed = { raw: data };
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const CP_PORT = 19640 + (process.pid % 300);
const LOCAL_PORT = 19940 + (process.pid % 300);
const CP_BASE = `http://127.0.0.1:${CP_PORT}`;
const LOCAL_BASE = `http://127.0.0.1:${LOCAL_PORT}`;

async function main() {
  const runNowCalls = [];
  const deferredJobId = "job-deferred-1";
  const unknownJobId = "job-does-not-exist";
  const retryAfter = new Date(Date.now() + 20 * 60 * 1000).toISOString();

  const stub = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const url = new URL(req.url, "http://127.0.0.1");
      const send = (status, obj) => {
        const buf = Buffer.from(JSON.stringify(obj));
        res.writeHead(status, { "Content-Type": "application/json", "Content-Length": buf.length });
        res.end(buf);
      };

      if (url.pathname === "/api/v1/agents/enroll") {
        return send(200, {
          agent_id: "test-agent-1",
          control_token: "test-control-token",
          control_token_expires_at: new Date(Date.now() + 900_000).toISOString(),
          lease_seconds: 300,
          server_time: new Date().toISOString(),
        });
      }
      if (/\/assignments$/.test(url.pathname)) {
        return send(200, {
          cursor: "1",
          pending_jobs: [],
          cancelled_job_ids: [],
          active_job_pids: [],
          deferred_jobs: [
            {
              job_id: deferredJobId,
              command_ref: "smoke/deferrable",
              package_key: "smoke",
              disruptive: false,
              retry_after: retryAfter,
              defer_count: 2,
            },
          ],
          desired_tags_revision: 0,
        });
      }
      if (/\/heartbeat$/.test(url.pathname)) {
        return send(200, { ok: true, next_heartbeat_seconds: 300 });
      }
      if (/\/run-now$/.test(url.pathname)) {
        let parsed = {};
        try {
          parsed = JSON.parse(body || "{}");
        } catch {
          /* ignore */
        }
        runNowCalls.push({ url: url.pathname, authorization: req.headers.authorization, body: parsed });
        if (url.pathname.includes(encodeURIComponent(unknownJobId)) || url.pathname.includes(unknownJobId)) {
          return send(404, { error: "unknown_job", job_id: unknownJobId });
        }
        return send(200, { ok: true, status: "queued", already_due: false });
      }
      return send(200, { ok: true });
    });
  });
  await new Promise((r) => stub.listen(CP_PORT, "127.0.0.1", r));

  const child = spawn(process.execPath, [path.join(__dirname, "..", "src", "server.js")], {
    env: {
      ...process.env,
      AGENT_LOCAL_PORT: String(LOCAL_PORT),
      AGENT_LOCAL_BIND: "127.0.0.1",
      // dotenv's loadDotenv uses override:false, so an .env file's own AGENT_UI_BEARER_TOKEN would
      // otherwise win over "not set here" — force it empty so allowUiApi only checks loopback.
      AGENT_UI_BEARER_TOKEN: "",
      AGENT_ID: "test-agent-1",
      CONTROL_PLANE_BASE_URL: CP_BASE,
      CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN: "test-bootstrap",
      PACKAGE_COMMAND_JOB_POLL_MS: "600000", // not relevant; keep the normal poll quiet
      CANCEL_POLL_MS: "0",
      CONTROL_PLANE_PUSH_MS: "600000",
      PM2_DISCOVERY_ENABLED: "false",
      PROCESS_DISCOVERY_ENABLED: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d.toString()));
  child.stderr.on("data", (d) => (out += d.toString()));

  try {
    // agent-service requires @aws-sdk/client-s3 (via logUploader.js) at module scope, same as
    // control-plane — observed 12-40s cold-load in this sandbox. Poll for readiness instead of a
    // fixed sleep.
    const start = Date.now();
    let pending = null;
    let lastErr = null;
    let lastStatus = null;
    while (Date.now() - start < 40000) {
      try {
        const r = await httpJson("GET", `${LOCAL_BASE}/v1/ui/pending-actions`);
        lastStatus = r.status;
        if (r.status === 200) {
          pending = r.body;
          break;
        }
      } catch (e) {
        lastErr = e;
      }
      if (child.exitCode !== null) throw new Error(`agent-service exited early with code ${child.exitCode}`);
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(
      pending,
      `agent-service local API did not become ready in time. lastStatus=${lastStatus} lastErr=${lastErr && lastErr.message}\n--- output ---\n${out}`,
    );

    const deferredList = pending.deferred_package_jobs;
    assert.ok(Array.isArray(deferredList), "pending-actions must include deferred_package_jobs");
    const entry = deferredList.find((d) => d.job_id === deferredJobId);
    assert.ok(entry, "the deferred job must be surfaced locally");
    assert.equal(entry.defer_count, 2);
    assert.equal(entry.retry_after, retryAfter);
    assert.equal(entry.package_key, "smoke");

    // Deferred jobs must not inflate the "needs a decision now" backlog count/badge.
    assert.equal(pending.total_package_backlog, 0);

    // And critically: a deferred job's id must NOT appear in awaiting_fingerprint. This is the
    // exact field launcher/poll-open.mjs uses to decide whether to keep popping the browser
    // window open and stealing focus (raise + topmost) every poll tick — a bug previously made a
    // deferred job impossible to ever get out of that "pending" fingerprint, so the popup never
    // stopped reappearing on top of the screen even though nothing needed the operator's attention.
    assert.equal(typeof pending.awaiting_fingerprint, "string");
    assert.ok(
      !pending.awaiting_fingerprint.split("|").includes(deferredJobId),
      `awaiting_fingerprint must not include a merely-deferred job (got "${pending.awaiting_fingerprint}") — ` +
        "the launcher would otherwise never stop raising the popup window",
    );
    assert.equal(pending.awaiting_fingerprint, "", "with only a deferred job and nothing else, fingerprint must be empty");

    // --- Run now: proxies to control-plane using this agent's own control_token -----------------
    const runNowRes = await httpJson(
      "POST",
      `${LOCAL_BASE}/v1/ui/jobs/${encodeURIComponent(deferredJobId)}/run-now`,
      {},
    );
    assert.equal(runNowRes.status, 200);
    const runNowBody = runNowRes.body;
    assert.equal(runNowBody.ok, true);
    assert.equal(runNowBody.status, "queued");

    const call = runNowCalls.find((c) => c.url === `/api/v1/jobs/${deferredJobId}/run-now`);
    assert.ok(call, "must forward to control-plane's run-now endpoint");
    assert.equal(call.authorization, "Bearer test-control-token", "must authenticate with the agent's own control_token");
    assert.equal(call.body.agent_id, "test-agent-1");

    // --- Error passthrough: control-plane's 404 must surface, not a generic 500/502 -------------
    const failRes = await httpJson(
      "POST",
      `${LOCAL_BASE}/v1/ui/jobs/${encodeURIComponent(unknownJobId)}/run-now`,
      {},
    );
    assert.equal(failRes.status, 404);
    assert.equal(failRes.body.error, "unknown_job");

    console.log("uiRunNow.test.js: all assertions passed");
  } finally {
    child.kill();
    stub.close();
    await new Promise((r) => setTimeout(r, 200));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
