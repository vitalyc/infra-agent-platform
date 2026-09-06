/**
 * The actual "cancelling… forever" bug report: an operator cancelled a job, then killed its
 * process manually, and it never resolved. cancelDuringExecution.test.js and
 * cancelPidMissing.test.js already prove the in-process cancel-check handles a live runner
 * correctly. This test covers the other, more likely culprit: agent-service restarting mid-job.
 *
 * After a restart, the new process has no in-memory runner for that job at all — no
 * cancelCheckTimer, no livenessTimer, no "close" handler, nothing watching it — even though
 * control-plane still shows it as active (and possibly "cancelling", if cancel_requested_at was
 * set before the restart). Left alone, nobody would ever post it a terminal result.
 *
 * This spins up the real agent-service (src/server.js) as a subprocess against a stub
 * control-plane, whose /assignments response reports an "orphan" job_id with a pid that is
 * already dead — simulating exactly that situation on the very first poll after a fresh start,
 * since the agent has no job of its own in flight yet. It must self-heal that job by posting a
 * terminal result with reason "job_pid_not_found", without ever being asked to run it.
 */
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");

const PORT = 19240 + (process.pid % 400);
const BASE = `http://127.0.0.1:${PORT}`;

/** A pid guaranteed to be dead: spawn a trivial process and wait for it to actually exit. */
function getDeadPid() {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ["-e", "process.exit(0)"]);
    const pid = p.pid;
    p.on("exit", () => resolve(pid));
  });
}

async function main() {
  const deadPid = await getDeadPid();
  const orphanJobId = "job-orphan-1";

  const posts = [];
  const stub = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const url = new URL(req.url, "http://127.0.0.1");
      const send = (obj) => {
        const buf = Buffer.from(JSON.stringify(obj));
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": buf.length });
        res.end(buf);
      };

      if (url.pathname === "/api/v1/agents/enroll") {
        return send({
          agent_id: "test-agent-1",
          control_token: "test-control-token",
          control_token_expires_at: new Date(Date.now() + 900_000).toISOString(),
          lease_seconds: 300,
          server_time: new Date().toISOString(),
        });
      }
      if (/\/assignments$/.test(url.pathname)) {
        return send({
          cursor: "1",
          pending_jobs: [],
          cancelled_job_ids: [],
          // The orphan: control-plane still thinks this agent owns it, with a pid that (as far
          // as this fresh agent-service process is concerned) it never spawned and knows nothing
          // about — exactly the shape of a job left behind by a restart.
          active_job_pids: [{ job_id: orphanJobId, pid: deadPid }],
          desired_tags_revision: 0,
        });
      }
      if (/\/heartbeat$/.test(url.pathname)) {
        return send({ ok: true, next_heartbeat_seconds: 30 });
      }
      if (url.pathname.endsWith("/result")) {
        let parsed = {};
        try {
          parsed = JSON.parse(body || "{}");
        } catch {
          /* ignore */
        }
        posts.push({ url: url.pathname, body: parsed });
        return send({ ok: true });
      }
      return send({ ok: true });
    });
  });
  await new Promise((r) => stub.listen(PORT, "127.0.0.1", r));

  const child = spawn(process.execPath, [path.join(__dirname, "..", "src", "server.js")], {
    env: {
      ...process.env,
      AGENT_LOCAL_PORT: "0",
      AGENT_ID: "test-agent-1",
      CONTROL_PLANE_BASE_URL: BASE,
      CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN: "test-bootstrap",
      PACKAGE_COMMAND_JOB_POLL_MS: "300",
      CANCEL_POLL_MS: "0", // not relevant to this test; keep it quiet
      CONTROL_PLANE_PUSH_MS: "600000", // heartbeat noise not needed for this test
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
    // control-plane — observed 12-40s cold-load in this sandbox (pure I/O wait). Give it room.
    const start = Date.now();
    let resultPost = null;
    while (Date.now() - start < 40000) {
      resultPost = posts.find((p) => p.url === `/api/v1/jobs/${orphanJobId}/result`);
      if (resultPost) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    assert.ok(resultPost, `agent-service must self-heal the orphaned job within 40s.\n--- output ---\n${out}`);
    assert.equal(resultPost.body.state, "failed");
    assert.equal(resultPost.body.reason, "job_pid_not_found");
    assert.equal(resultPost.body.job_id, orphanJobId);
    assert.equal(resultPost.body.agent_id, "test-agent-1");

    console.log("orphanReconciliation.test.js: all assertions passed");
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
