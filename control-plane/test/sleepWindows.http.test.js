/**
 * Sleep windows over HTTP: schedule, heartbeat directive, held queue, sleep-check, wake.
 */
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { spawn } = require("node:child_process");

const PORT = 19100 + (process.pid % 400);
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
      const r = await fetch(`${BASE}/api/v1/hosts`, { headers: uiHeaders() });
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
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cp-sleep-")), "state.json");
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
  child.stdout.on("data", (d) => {
    serverOutput += d.toString();
  });
  child.stderr.on("data", (d) => {
    serverOutput += d.toString();
  });

  try {
    await waitForServer(child);

    async function enroll(agentId) {
      const r = await fetch(`${BASE}/api/v1/agents/enroll`, {
        method: "POST",
        headers: { Authorization: `Bearer ${BOOTSTRAP_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          agent_id: agentId,
          host_facts: { hostname: agentId, os_family: "windows" },
        }),
      });
      assert.equal(r.status, 200, "enroll should succeed");
      return r.json();
    }

    async function heartbeat(agentId, token, extra) {
      const r = await fetch(`${BASE}/api/v1/agents/${agentId}/heartbeat`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          agent_id: agentId,
          host_facts: { hostname: agentId, os_family: "windows" },
          host_status: {},
          service_instances: [
            { service_type: "injecto", instance_key: "main", status: "live" },
          ],
          ...extra,
        }),
      });
      const body = await r.json();
      assert.equal(r.status, 200, JSON.stringify(body));
      return body;
    }

    const { control_token: tokenA } = await enroll("sleep-a");
    const { control_token: tokenB } = await enroll("sleep-b");

    const before = await heartbeat("sleep-a", tokenA);
    assert.equal(before.sleep, null);

    const startsAt = new Date(Date.now() - 60 * 1000).toISOString();
    const until = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const createdResp = await fetch(`${BASE}/api/v1/sleep-windows`, {
      method: "POST",
      headers: uiHeaders(),
      body: JSON.stringify({
        agent_ids: ["sleep-a", "sleep-b"],
        starts_at: startsAt,
        until,
        timezone: "UTC",
      }),
    });
    const created = await createdResp.json();
    assert.equal(createdResp.status, 201, JSON.stringify(created));
    assert.equal(created.windows.length, 2);
    assert.ok(created.batch_id);

    const overlap = await fetch(`${BASE}/api/v1/sleep-windows`, {
      method: "POST",
      headers: uiHeaders(),
      body: JSON.stringify({
        agent_ids: ["sleep-a"],
        starts_at: new Date().toISOString(),
        until: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      }),
    });
    assert.equal(overlap.status, 409);

    const windowA = created.windows.find((w) => w.agent_id === "sleep-a");
    const directed = await heartbeat("sleep-a", tokenA, {
      sleep_ack: { window_id: windowA.window_id, phase: "deferred" },
      host_status: {
        system: {
          cpu_percent: 4,
          disk: [{ mount: "C:", used_percent: 10 }],
          memory: { total_bytes: 1000, free_bytes: 400, used_bytes: 600 },
        },
      },
    });
    assert.equal(directed.sleep.window_id, windowA.window_id);

    const jobResp = await fetch(`${BASE}/api/v1/jobs`, {
      method: "POST",
      headers: uiHeaders(),
      body: JSON.stringify({
        type: "package_command",
        targets: { agent_ids: ["sleep-a"] },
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
    const job = await jobResp.json();
    assert.equal(jobResp.status, 201, JSON.stringify(job));

    const held = await fetch(`${BASE}/api/v1/agents/sleep-a/assignments`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const heldBody = await held.json();
    assert.equal(held.status, 200);
    assert.equal(heldBody.pending_jobs.length, 0, "jobs stay queued during the window");

    const hostsDuringDefer = await fetch(`${BASE}/api/v1/hosts`, { headers: uiHeaders() });
    const hostsBody = await hostsDuringDefer.json();
    const hostA = hostsBody.hosts.find((h) => h.agent_id === "sleep-a");
    assert.equal(hostA.agent_status, "live");
    assert.equal(hostA.sleep.deferred_reason, "in_flight_job");

    const check = await fetch(`${BASE}/api/v1/agents/sleep-a/sleep-check`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
      body: JSON.stringify({ window_id: windowA.window_id, phase: "enter" }),
    });
    const checkBody = await check.json();
    assert.equal(check.status, 200, JSON.stringify(checkBody));
    assert.equal(checkBody.action, "sleep");
    assert.ok(checkBody.server_time);

    const hostsSleeping = await fetch(`${BASE}/api/v1/hosts`, { headers: uiHeaders() });
    const sleeping = (await hostsSleeping.json()).hosts.find((h) => h.agent_id === "sleep-a");
    assert.equal(sleeping.agent_status, "sleeping");
    assert.equal(sleeping.service_counts.live, 1);

    const cheap = await heartbeat("sleep-a", tokenA, {
      sleeping: true,
      host_facts: { hostname: "replaced-while-asleep" },
      host_status: {
        uptime_seconds: 42,
        system: { cpu_percent: 0.5, memory: { total_bytes: 100, free_bytes: 40, used_bytes: 60 } },
      },
      service_instances: [],
    });
    assert.equal(cheap.sleep.window_id, windowA.window_id);
    const hostsAfterCheap = await fetch(`${BASE}/api/v1/hosts`, { headers: uiHeaders() });
    const cheapHost = (await hostsAfterCheap.json()).hosts.find((h) => h.agent_id === "sleep-a");
    assert.equal(cheapHost.agent_status, "sleeping");
    assert.equal(cheapHost.service_counts.live, 1, "a cheap heartbeat must not age services");
    assert.equal(cheapHost.metrics.cpu_percent, 0.5);
    assert.equal(cheapHost.metrics.disk[0].mount, "C:");
    assert.notEqual(cheapHost.display_hostname, "replaced-while-asleep");

    const extendedUntil = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
    const extendResp = await fetch(`${BASE}/api/v1/sleep-windows/extend`, {
      method: "POST",
      headers: uiHeaders(),
      body: JSON.stringify({ batch_id: created.batch_id, until: extendedUntil }),
    });
    assert.equal(extendResp.status, 200);

    const checkB = await fetch(`${BASE}/api/v1/agents/sleep-b/sleep-check`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenB}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phase: "check" }),
    });
    const checkBBody = await checkB.json();
    assert.equal(checkB.status, 200);
    assert.equal(checkBBody.action, "sleep");
    assert.equal(Date.parse(checkBBody.until), Date.parse(extendedUntil));

    const wakeResp = await fetch(`${BASE}/api/v1/sleep-windows/wake`, {
      method: "POST",
      headers: uiHeaders(),
      body: JSON.stringify({ batch_id: created.batch_id }),
    });
    assert.equal(wakeResp.status, 200);

    const woken = await fetch(`${BASE}/api/v1/agents/sleep-a/sleep-check`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}`, "Content-Type": "application/json" },
      body: JSON.stringify({ window_id: windowA.window_id, phase: "check" }),
    });
    const wokenBody = await woken.json();
    assert.equal(wokenBody.action, "wake");

    const released = await fetch(`${BASE}/api/v1/agents/sleep-a/assignments`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const releasedBody = await released.json();
    assert.equal(releasedBody.pending_jobs.length, 1);
    assert.equal(releasedBody.pending_jobs[0].job_id, job.job_id);

    const hostsAfter = await fetch(`${BASE}/api/v1/hosts`, { headers: uiHeaders() });
    const after = (await hostsAfter.json()).hosts.find((h) => h.agent_id === "sleep-a");
    assert.equal(after.agent_status, "live");
    assert.equal(after.sleep, null);
  } catch (err) {
    console.error(serverOutput);
    throw err;
  } finally {
    child.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
