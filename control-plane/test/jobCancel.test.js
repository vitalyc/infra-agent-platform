/**
 * Cancel mechanism (Task #20 of the job-47-stuck-forever fix): operator-initiated cancel via
 * POST /api/v1/jobs/{id}/cancel.
 *
 * Store.requestJobCancel/getAssignmentsForAgent live inside server.js's Store class, which is not
 * separately exported (server.js calls main() and binds a real port on require — see jobProgress.js's
 * header comment for why that module was extracted). So this test spawns the real server as a
 * subprocess and drives it over HTTP, the same way an operator (portal) and an agent actually would.
 *
 * Covers:
 *  - cancelling a still-`queued` job finalizes it to `cancelled` immediately (never dispatched,
 *    nobody to wait on) and it disappears from that agent's assignment poll.
 *  - cancelling an in-flight (`running`) job only stamps `cancel_requested_at` and leaves status
 *    alone — the agent must confirm; it also shows up in `cancelled_job_ids` on the next assignments
 *    poll (the poll a real agent's cancel-checker would use, since the normal one skips while a job
 *    is in flight).
 *  - the agent's own POST .../result confirms the cancel (state: "cancelled") and finalizes it.
 *  - double-cancel is idempotent; cancelling an unknown job is 404; cancelling an already-terminal
 *    job is 409.
 */
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { spawn } = require("node:child_process");

const PORT = 18790 + (process.pid % 500);
const BASE = `http://127.0.0.1:${PORT}`;
const UI_TOKEN = "test-ui-token";
const BOOTSTRAP_TOKEN = "test-bootstrap-token";

function uiHeaders() {
  return { Authorization: `Bearer ${UI_TOKEN}`, "Content-Type": "application/json" };
}

// server.js requires @aws-sdk/client-s3 at module scope, which is a large package that has been
// observed to take 12-40s to cold-load in this sandbox (pure I/O wait, not CPU) — see
// installatorVersionsStore.test.js's known-slow note. 45s gives that comfortable headroom.
async function waitForServer(child, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/api/v1/ui/jobs`, { headers: uiHeaders() });
      if (r.status === 200) return;
    } catch {
      // not up yet
    }
    if (child.exitCode !== null) throw new Error(`server exited early with code ${child.exitCode}`);
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("server did not become ready in time");
}

async function main() {
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cp-cancel-")), "state.json");
  const child = spawn(process.execPath, [path.join(__dirname, "..", "src", "server.js")], {
    env: {
      ...process.env,
      CONTROL_PLANE_BIND: "127.0.0.1",
      CONTROL_PLANE_PORT: String(PORT),
      CONTROL_PLANE_UI_TOKEN: UI_TOKEN,
      CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
      CONTROL_PLANE_STATE_FILE: stateFile,
      CONTROL_PLANE_API_LOG: "false",
      CONTROL_PLANE_DEBUG_TOKEN: "",
      // Force the legacy bearer-token auth path regardless of any real dev-environment .env file
      // (dotenv's default override:false won't clobber these once already present in the child's
      // env), so this test never depends on reaching the real auth-service/Cognito.
      AUTH_SERVICE_BASE_URL: "",
      COGNITO_POOL_ID: "",
      COGNITO_CLIENT_ID: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverOutput = "";
  child.stdout.on("data", (d) => (serverOutput += d.toString()));
  child.stderr.on("data", (d) => (serverOutput += d.toString()));

  try {
    await waitForServer(child);

    async function enroll(agentId) {
      const r = await fetch(`${BASE}/api/v1/agents/enroll`, {
        method: "POST",
        headers: { Authorization: `Bearer ${BOOTSTRAP_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: agentId, host_facts: {} }),
      });
      assert.equal(r.status, 200, "enroll should succeed");
      return r.json();
    }

    async function createJob(agentId) {
      const r = await fetch(`${BASE}/api/v1/jobs`, {
        method: "POST",
        headers: uiHeaders(),
        body: JSON.stringify({
          type: "package_command",
          targets: { agent_ids: [agentId] },
          command_ref: "smoke/hello",
          package: {
            package_key: "smoke",
            package_version: "1.0.0",
            artifact: { kind: "zip", url: "https://example.invalid/x.zip", sha256: "a".repeat(64) },
          },
          entry: { relative_path: "hello.bat", kind: "bat_cmd" },
          policy: { require_user_approval: false },
        }),
      });
      const parsed = await r.json();
      assert.equal(r.status, 201, `job creation should succeed: ${JSON.stringify(parsed)}`);
      return parsed;
    }

    async function getUiJob(jobId) {
      const r = await fetch(`${BASE}/api/v1/ui/jobs/${jobId}`, { headers: uiHeaders() });
      assert.equal(r.status, 200);
      return (await r.json()).job;
    }

    async function cancelJob(jobId) {
      const r = await fetch(`${BASE}/api/v1/jobs/${jobId}/cancel`, { method: "POST", headers: uiHeaders() });
      return { status: r.status, body: await r.json() };
    }

    async function getAssignments(agentId, controlToken) {
      const r = await fetch(`${BASE}/api/v1/agents/${agentId}/assignments`, {
        headers: { Authorization: `Bearer ${controlToken}` },
      });
      assert.equal(r.status, 200);
      return r.json();
    }

    // --- 1) cancelling a still-queued job finalizes immediately, no agent involved -------------
    {
      const { control_token: controlToken } = await enroll("agent-cancel-a");
      const { job_id: jobId } = await createJob("agent-cancel-a");

      const before = await getAssignments("agent-cancel-a", controlToken);
      assert.ok(
        before.pending_jobs.some((j) => j.job_id === jobId),
        "job should be assignable before cancel",
      );

      const { status, body } = await cancelJob(jobId);
      assert.equal(status, 200);
      assert.equal(body.status, "cancelled");
      assert.equal(body.pending_agent_confirmation, false, "queued jobs need no agent confirmation");

      const job = await getUiJob(jobId);
      assert.equal(job.status, "cancelled");
      assert.equal(job.cancelled, true);
      assert.equal(job.reason, "cancelled_by_operator");
      assert.ok(job.cancel_requested_at, "cancel_requested_at must be recorded even for the fast path");

      const after = await getAssignments("agent-cancel-a", controlToken);
      assert.ok(
        !after.pending_jobs.some((j) => j.job_id === jobId),
        "a cancelled job must never be handed to the agent",
      );
    }

    // --- 2a) cancelling awaiting_user finalizes immediately (no process spawned yet) ----------
    {
      const { control_token: controlToken } = await enroll("agent-cancel-await");
      const { job_id: jobId } = await createJob("agent-cancel-await");

      const stateResp = await fetch(`${BASE}/api/v1/jobs/${jobId}/state`, {
        method: "POST",
        headers: { Authorization: `Bearer ${controlToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: "agent-cancel-await", state: "awaiting_user" }),
      });
      assert.equal(stateResp.status, 200);

      const { status, body } = await cancelJob(jobId);
      assert.equal(status, 200);
      assert.equal(body.status, "cancelled");
      assert.equal(body.pending_agent_confirmation, false, "awaiting_user needs no agent confirmation");

      const job = await getUiJob(jobId);
      assert.equal(job.status, "cancelled");
      assert.equal(job.reason, "cancelled_by_operator");

      // Still-live approval waiters must see the id so cancelSignal can fire.
      const assignments = await getAssignments("agent-cancel-await", controlToken);
      assert.ok(
        assignments.cancelled_job_ids.includes(jobId),
        "recently cancelled awaiting_user jobs stay in cancelled_job_ids briefly",
      );
    }

    // --- 2) cancelling an in-flight job only flags it; agent must confirm ----------------------
    {
      const { control_token: controlToken } = await enroll("agent-cancel-b");
      const { job_id: jobId } = await createJob("agent-cancel-b");

      // Simulate the agent picking the job up and starting it (as it would after polling assignments).
      const stateResp = await fetch(`${BASE}/api/v1/jobs/${jobId}/state`, {
        method: "POST",
        headers: { Authorization: `Bearer ${controlToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: "agent-cancel-b", state: "running" }),
      });
      assert.equal(stateResp.status, 200);

      // Agent reports the spawned process's pid, as packageCommandJobRunner.js now does right
      // after spawn — this is what lets an operator find the process in Task Manager, and what
      // lets a *different* agent-service instance (e.g. after a restart) recognize this job as
      // orphaned and self-heal it via active_job_pids.
      const progressResp = await fetch(`${BASE}/api/v1/jobs/${jobId}/progress`, {
        method: "POST",
        headers: { Authorization: `Bearer ${controlToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: "agent-cancel-b", phase: "running", pid: 4821 }),
      });
      assert.equal(progressResp.status, 200);

      const assignmentsWithPid = await getAssignments("agent-cancel-b", controlToken);
      assert.deepEqual(
        assignmentsWithPid.active_job_pids,
        [{ job_id: jobId, pid: 4821 }],
        "the running job's pid must be surfaced for orphan self-heal checks",
      );

      const { status, body } = await cancelJob(jobId);
      assert.equal(status, 200);
      assert.equal(body.status, "running", "status must not change until the agent confirms");
      assert.equal(body.pending_agent_confirmation, true);

      const job = await getUiJob(jobId);
      assert.equal(job.status, "running", "still running in the store too");
      assert.ok(job.cancel_requested_at);

      // The agent's fast cancel-poll (not gated by packageJobInFlight) would see this here:
      const assignments = await getAssignments("agent-cancel-b", controlToken);
      assert.ok(
        assignments.cancelled_job_ids.includes(jobId),
        "an in-flight cancel request must surface in cancelled_job_ids for the owning agent",
      );

      // Idempotent: cancelling again before the agent confirms must not error or double-log.
      const second = await cancelJob(jobId);
      assert.equal(second.status, 200);
      assert.equal(second.body.already_requested, true);
      assert.equal(second.body.pending_agent_confirmation, true);

      // Agent kills the process tree and confirms via its normal result-reporting path.
      const resultResp = await fetch(`${BASE}/api/v1/jobs/${jobId}/result`, {
        method: "POST",
        headers: { Authorization: `Bearer ${controlToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          agent_id: "agent-cancel-b",
          state: "cancelled",
          cancelled: true,
          reason: "cancelled_by_operator",
          exit_code: null,
        }),
      });
      assert.equal(resultResp.status, 200);

      const finalJob = await getUiJob(jobId);
      assert.equal(finalJob.status, "cancelled");

      // No longer active, so it must drop out of cancelled_job_ids and active_job_pids too.
      const finalAssignments = await getAssignments("agent-cancel-b", controlToken);
      assert.ok(!finalAssignments.cancelled_job_ids.includes(jobId));
      assert.ok(!finalAssignments.active_job_pids.some((p) => p.job_id === jobId));
    }

    // --- 3) error cases: unknown job -> 404, already-terminal job -> 409 -----------------------
    {
      const unknown = await cancelJob("job-does-not-exist");
      assert.equal(unknown.status, 404);
      assert.equal(unknown.body.error, "unknown_job");

      const { job_id: jobId } = await createJob("agent-cancel-a"); // reuse enrolled agent
      const first = await cancelJob(jobId); // queued -> cancelled immediately
      assert.equal(first.status, 200);
      const second = await cancelJob(jobId); // already terminal now
      assert.equal(second.status, 409);
      assert.equal(second.body.error, "job_already_terminal");
    }

    // --- 4) cancel requires operator auth, not agent tokens -------------------------------------
    {
      const r = await fetch(`${BASE}/api/v1/jobs/some-job/cancel`, { method: "POST" });
      assert.equal(r.status, 401, "cancel with no auth at all must be rejected");
    }

    console.log("jobCancel.test.js: all assertions passed");
  } catch (e) {
    console.error("--- server stdout/stderr ---\n" + serverOutput);
    throw e;
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 200));
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
