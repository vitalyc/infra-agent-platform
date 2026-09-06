/**
 * Job history retention + per-job log budget.
 *
 * The store is fully resident in memory and rewritten into the state file on every flush, so a job
 * map that only ever grows is both a memory leak and an ever-slower assignment poll. This test
 * pins the three bounds that stop that:
 *
 *  - terminal jobs beyond CONTROL_PLANE_JOB_RETENTION_MAX are evicted;
 *  - an active (non-terminal) job is never evicted, however far over the cap the store is, because
 *    an agent may still be executing it and has to be able to post its result;
 *  - a job's retained console log is capped in characters, not just in chunk count.
 *
 * Store lives inside server.js and is not separately exported (see jobCancel.test.js's header), so
 * this drives a real server over HTTP and reads the footprint back from /api/v1/debug/memory.
 */
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { spawn } = require("node:child_process");

const PORT = 19310 + (process.pid % 500);
const BASE = `http://127.0.0.1:${PORT}`;
const UI_TOKEN = "test-ui-token";
const DEBUG_TOKEN = "test-debug-token";
const BOOTSTRAP_TOKEN = "test-bootstrap-token";
const RETENTION_MAX = 5;
const LOG_MAX_CHARS = 4000;

function uiHeaders() {
  return { Authorization: `Bearer ${UI_TOKEN}`, "Content-Type": "application/json" };
}

function sumLogChars(events) {
  if (!Array.isArray(events)) return 0;
  return events.reduce((total, ev) => total + (ev && ev.text ? String(ev.text).length : 0), 0);
}

// server.js cold-loads @aws-sdk/client-s3 at module scope, which has been observed to take tens of
// seconds in CI sandboxes (pure I/O wait) — same allowance as the other spawn-based tests.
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
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cp-retention-")), "state.json");
  const child = spawn(process.execPath, [path.join(__dirname, "..", "src", "server.js")], {
    env: {
      ...process.env,
      CONTROL_PLANE_BIND: "127.0.0.1",
      CONTROL_PLANE_PORT: String(PORT),
      CONTROL_PLANE_UI_TOKEN: UI_TOKEN,
      CONTROL_PLANE_DEBUG_TOKEN: DEBUG_TOKEN,
      CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
      CONTROL_PLANE_STATE_FILE: stateFile,
      CONTROL_PLANE_API_LOG: "false",
      CONTROL_PLANE_JOB_RETENTION_MAX: String(RETENTION_MAX),
      CONTROL_PLANE_JOB_RETENTION_MS: "0",
      CONTROL_PLANE_JOB_PRUNE_INTERVAL_MS: "500",
      CONTROL_PLANE_JOB_LOG_MAX_CHARS: String(LOG_MAX_CHARS),
      CONTROL_PLANE_STATE_FLUSH_MS: "300",
      // Force the legacy bearer-token auth path regardless of any real dev .env on the machine.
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
      return parsed.job_id;
    }

    async function postState(jobId, agentId, controlToken, state) {
      const r = await fetch(`${BASE}/api/v1/jobs/${jobId}/state`, {
        method: "POST",
        headers: { Authorization: `Bearer ${controlToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: agentId, state }),
      });
      assert.equal(r.status, 200, `state ${state} should be accepted`);
    }

    async function postLog(jobId, agentId, controlToken, text) {
      const r = await fetch(`${BASE}/api/v1/jobs/${jobId}/logs`, {
        method: "POST",
        headers: { Authorization: `Bearer ${controlToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: agentId, stream: "stdout", text }),
      });
      assert.equal(r.status, 200, "log append should be accepted");
    }

    async function finishJob(jobId, agentId, controlToken) {
      const r = await fetch(`${BASE}/api/v1/jobs/${jobId}/result`, {
        method: "POST",
        headers: { Authorization: `Bearer ${controlToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ agent_id: agentId, state: "succeeded", exit_code: 0 }),
      });
      assert.equal(r.status, 200, "result should be accepted");
    }

    async function footprint() {
      const r = await fetch(`${BASE}/api/v1/debug/memory`, {
        headers: { Authorization: `Bearer ${DEBUG_TOKEN}` },
      });
      assert.equal(r.status, 200, "debug memory route should be enabled");
      return r.json();
    }

    async function waitForPrune(predicate, label, timeoutMs = 10000) {
      const start = Date.now();
      let last = null;
      while (Date.now() - start < timeoutMs) {
        last = await footprint();
        if (predicate(last.store)) return last;
        await new Promise((r) => setTimeout(r, 150));
      }
      throw new Error(`${label} (last footprint: ${JSON.stringify(last && last.store)})`);
    }

    const agentId = "agent-retention";
    const { control_token: controlToken } = await enroll(agentId);

    // --- 1) the probe reports the shape the diagnosis relies on --------------------------------
    {
      const probe = await footprint();
      assert.ok(probe.memory_bytes.rss > 0, "rss must be reported");
      assert.ok(probe.memory_bytes.heap_used > 0, "heap_used must be reported");
      assert.equal(probe.store.limits.job_retention_max, RETENTION_MAX);
      assert.equal(probe.store.limits.job_log_max_chars, LOG_MAX_CHARS);
      assert.equal(probe.store.agents, 1);

      const unauthorized = await fetch(`${BASE}/api/v1/debug/memory`);
      assert.equal(unauthorized.status, 401, "the memory probe must not be readable without the debug token");
    }

    // --- 2) terminal jobs are evicted down to the cap ------------------------------------------
    {
      const created = [];
      for (let i = 0; i < RETENTION_MAX + 4; i += 1) {
        const jobId = await createJob(agentId);
        created.push(jobId);
        await postState(jobId, agentId, controlToken, "running");
        await finishJob(jobId, agentId, controlToken);
      }

      const after = await waitForPrune(
        (s) => s.jobs <= RETENTION_MAX,
        `job count never fell to the ${RETENTION_MAX}-job retention cap`,
      );
      assert.equal(after.store.jobs, RETENTION_MAX, "prune should stop exactly at the cap");

      // Oldest go first, newest survive.
      const newest = created[created.length - 1];
      const oldest = created[0];
      const newestResp = await fetch(`${BASE}/api/v1/ui/jobs/${newest}`, { headers: uiHeaders() });
      assert.equal(newestResp.status, 200, "the most recent job must be retained");
      const oldestResp = await fetch(`${BASE}/api/v1/ui/jobs/${oldest}`, { headers: uiHeaders() });
      assert.equal(oldestResp.status, 404, "the oldest terminal job must be evicted");
    }

    // --- 3) an active job survives pruning, however far over the cap ---------------------------
    {
      const activeJobId = await createJob(agentId);
      await postState(activeJobId, agentId, controlToken, "running");

      for (let i = 0; i < RETENTION_MAX + 3; i += 1) {
        const jobId = await createJob(agentId);
        await postState(jobId, agentId, controlToken, "running");
        await finishJob(jobId, agentId, controlToken);
      }

      await waitForPrune((s) => s.jobs <= RETENTION_MAX, "job count never fell back to the cap");
      const stillThere = await fetch(`${BASE}/api/v1/ui/jobs/${activeJobId}`, { headers: uiHeaders() });
      assert.equal(stillThere.status, 200, "a running job must never be pruned");
      assert.equal((await stillThere.json()).job.status, "running");

      // And it can still complete normally after everything around it was evicted.
      await finishJob(activeJobId, agentId, controlToken);
    }

    // --- 4) per-job console log is capped in characters ----------------------------------------
    {
      const jobId = await createJob(agentId);
      await postState(jobId, agentId, controlToken, "running");

      const chunk = "x".repeat(1000);
      const chunks = 12; // 12000 chars streamed against a 4000-char budget
      for (let i = 0; i < chunks; i += 1) await postLog(jobId, agentId, controlToken, chunk);

      const detail = await fetch(`${BASE}/api/v1/ui/jobs/${jobId}`, { headers: uiHeaders() });
      assert.equal(detail.status, 200);
      const job = (await detail.json()).job;
      assert.ok(
        job.log_text.length <= LOG_MAX_CHARS,
        `retained log text should be trimmed to the budget, got ${job.log_text.length}`,
      );
      assert.ok(job.log_text.length > 0, "the tail of the log must still be retained");
      assert.ok(job.log_events_dropped > 0, "dropped chunks should be accounted for");

      const probe = await footprint();
      const entry = probe.store.heaviest_jobs.find((j) => j.job_id === jobId);
      assert.ok(entry, "the job should appear in the heaviest_jobs breakdown");
      assert.ok(entry.log_chars <= LOG_MAX_CHARS, "footprint should report the trimmed size");

      await finishJob(jobId, agentId, controlToken);
    }

    // --- 5) the state file stays parseable, and shrinks with retention -------------------------
    {
      function readState() {
        if (!fs.existsSync(stateFile)) return null;
        const raw = fs.readFileSync(stateFile, "utf8");
        if (!raw.trim()) return null;
        return JSON.parse(raw);
      }

      // Prune and flush run on independent timers, so the file is only guaranteed to reflect the
      // retention cap after a prune has happened *and* a later flush has landed.
      const start = Date.now();
      let parsed = null;
      while (Date.now() - start < 10000) {
        parsed = readState();
        if (parsed && Array.isArray(parsed.jobs) && parsed.jobs.length <= RETENTION_MAX) break;
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.ok(parsed, "state file should have been flushed");
      assert.equal(parsed.version, 3);
      assert.ok(Array.isArray(parsed.jobs), "jobs should persist as an array");
      assert.ok(
        parsed.jobs.length <= RETENTION_MAX,
        `the persisted job list must respect retention, got ${parsed.jobs.length}`,
      );
      assert.ok(
        parsed.agents.some((a) => a.agent_id === agentId),
        "the enrolled agent should persist",
      );
      for (const job of parsed.jobs) {
        assert.ok(
          sumLogChars(job.log_events) <= LOG_MAX_CHARS,
          `persisted job ${job.job_id} should carry only trimmed logs`,
        );
      }
    }

    console.log("jobRetention.test.js: all assertions passed");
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
