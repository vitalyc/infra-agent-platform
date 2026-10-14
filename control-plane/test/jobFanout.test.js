/**
 * Multi-host POST /api/v1/jobs fans out to one job document per host.
 *
 * Shared target_agent_ids on a single job meant the first host to leave queued starved every
 * other host, and status/logs were last-write-wins. This pins the fan-out: three agent_ids
 * become three jobs, assignments stay isolated, finishing one does not terminalize the others.
 *
 * Store lives inside server.js (see jobCancel.test.js header), so this drives a real server over HTTP.
 */
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { spawn } = require("node:child_process");

const PORT = 18910 + (process.pid % 500);
const BASE = `http://127.0.0.1:${PORT}`;
const UI_TOKEN = "test-ui-token";
const BOOTSTRAP_TOKEN = "test-bootstrap-token";

function uiHeaders() {
  return { Authorization: `Bearer ${UI_TOKEN}`, "Content-Type": "application/json" };
}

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
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cp-fanout-")), "state.json");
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

    async function postJobs(agentIds) {
      const r = await fetch(`${BASE}/api/v1/jobs`, {
        method: "POST",
        headers: uiHeaders(),
        body: JSON.stringify({
          type: "package_command",
          targets: { agent_ids: agentIds },
          command_ref: "smoke/hello",
          package: {
            package_key: "smoke",
            package_version: "1.0.0",
            artifact: {
              kind: "zip",
              url: "https://example.invalid/api/v1/agents/{agent_id}/command-bundles/smoke.zip",
              sha256: "a".repeat(64),
            },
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

    async function getAssignments(agentId, controlToken) {
      const r = await fetch(`${BASE}/api/v1/agents/${agentId}/assignments`, {
        headers: { Authorization: `Bearer ${controlToken}` },
      });
      assert.equal(r.status, 200);
      return r.json();
    }

    const hosts = ["agent-fanout-a", "agent-fanout-b", "agent-fanout-c"];
    const tokens = {};
    for (const id of hosts) {
      const enrolled = await enroll(id);
      tokens[id] = enrolled.control_token;
    }

    // --- 1) three hosts → three jobs, shared batch_id, per-host artifact URL -------------------
    const created = await postJobs([...hosts, "agent-fanout-a"]);
    assert.equal(created.job_ids.length, 3, "duplicate agent_ids must not create extra jobs");
    assert.equal(created.job_id, created.job_ids[0], "job_id is the first created job");
    assert.ok(created.batch_id, "multi-host create stamps a batch_id");
    assert.match(created.batch_id, /^batch-\d+$/);
    assert.equal(created.per_target.length, 3);
    const byAgent = new Map(created.per_target.map((row) => [row.agent_id, row]));
    for (const id of hosts) {
      const row = byAgent.get(id);
      assert.ok(row, `per_target missing ${id}`);
      assert.equal(row.status, "queued");
      assert.ok(row.job_id);
    }

    const jobs = [];
    for (const row of created.per_target) {
      const job = await getUiJob(row.job_id);
      jobs.push(job);
      assert.deepEqual(job.target_agent_ids, [row.agent_id]);
      assert.equal(job.batch_id, created.batch_id);
      assert.equal(job.status, "queued");
      const expectedUrl = `https://example.invalid/api/v1/agents/${encodeURIComponent(row.agent_id)}/command-bundles/smoke.zip`;
      assert.equal(job.package.artifact.url, expectedUrl);
    }

    // --- 2) each agent is offered only its own job ----------------------------------------------
    for (const id of hosts) {
      const assignments = await getAssignments(id, tokens[id]);
      const pendingIds = assignments.pending_jobs.map((j) => j.job_id);
      const ownJobId = byAgent.get(id).job_id;
      assert.deepEqual(pendingIds, [ownJobId], `${id} must only see its own queued job`);
    }

    // --- 3) finishing one host does not starve or terminalize the others -----------------------
    const hostA = hosts[0];
    const jobA = byAgent.get(hostA).job_id;
    const jobB = byAgent.get(hosts[1]).job_id;
    const jobC = byAgent.get(hosts[2]).job_id;

    const stateResp = await fetch(`${BASE}/api/v1/jobs/${jobA}/state`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens[hostA]}`, "Content-Type": "application/json" },
      body: JSON.stringify({ agent_id: hostA, state: "running" }),
    });
    assert.equal(stateResp.status, 200);

    const stillB = await getAssignments(hosts[1], tokens[hosts[1]]);
    assert.ok(
      stillB.pending_jobs.some((j) => j.job_id === jobB),
      "host B must still be offered its job after A leaves queued",
    );
    assert.equal((await getUiJob(jobB)).status, "queued");

    const resultResp = await fetch(`${BASE}/api/v1/jobs/${jobA}/result`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens[hostA]}`, "Content-Type": "application/json" },
      body: JSON.stringify({ agent_id: hostA, state: "succeeded", exit_code: 0 }),
    });
    assert.equal(resultResp.status, 200);
    assert.equal((await getUiJob(jobA)).status, "succeeded");
    assert.equal((await getUiJob(jobB)).status, "queued");
    assert.equal((await getUiJob(jobC)).status, "queued");

    const cross = await fetch(`${BASE}/api/v1/jobs/${jobA}/result`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens[hosts[1]]}`, "Content-Type": "application/json" },
      body: JSON.stringify({ agent_id: hosts[1], state: "failed" }),
    });
    assert.equal(cross.status, 400);
    const crossBody = await cross.json();
    assert.equal(crossBody.error, "job_agent_mismatch");

    // --- 4) single-host create has no batch_id -------------------------------------------------
    const single = await postJobs(["agent-fanout-a"]);
    assert.equal(single.job_ids.length, 1);
    assert.equal(single.batch_id, undefined);
    assert.equal((await getUiJob(single.job_id)).batch_id, null);

    // --- 5) injecto_recipe fans out the same way ----------------------------------------------
    const recipe = await fetch(`${BASE}/api/v1/jobs`, {
      method: "POST",
      headers: uiHeaders(),
      body: JSON.stringify({
        type: "injecto_recipe",
        targets: { agent_ids: ["agent-fanout-b", "agent-fanout-c"] },
        steps: [
          {
            op: "package_command",
            command_ref: "injecto-helpers/rename",
            package: {
              package_key: "injecto-helpers",
              artifact: {
                kind: "zip",
                url: "https://example.invalid/api/v1/agents/{agent_id}/command-bundles/injecto-helpers.zip",
                sha256: "b".repeat(64),
              },
            },
            entry: { relative_path: "rename.ps1", kind: "powershell" },
          },
        ],
        policy: { require_user_approval: false },
      }),
    });
    const recipeBody = await recipe.json();
    assert.equal(recipe.status, 201, JSON.stringify(recipeBody));
    assert.equal(recipeBody.job_ids.length, 2);
    assert.ok(recipeBody.batch_id);
    const recipeB = await getUiJob(recipeBody.per_target.find((r) => r.agent_id === "agent-fanout-b").job_id);
    assert.deepEqual(recipeB.target_agent_ids, ["agent-fanout-b"]);
    assert.equal(
      recipeB.steps[0].package.artifact.url,
      "https://example.invalid/api/v1/agents/agent-fanout-b/command-bundles/injecto-helpers.zip",
    );

    console.log("jobFanout.test.js: all assertions passed");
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
