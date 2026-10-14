/**
 * GET /v1/debug/log-upload: disabled returns status; enabled clears skip cache and ticks.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");

function httpJson(method, urlString) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlString);
    const req = http.request(
      {
        method,
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + (u.search || ""),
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
    req.end();
  });
}

async function waitHealth(base, timeoutMs) {
  const start = Date.now();
  let lastErr = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await httpJson("GET", `${base}/health`);
      if (r.status === 200) return;
      lastErr = new Error(`health ${r.status}`);
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw lastErr || new Error("health timeout");
}

function spawnAgent(env) {
  const child = spawn(process.execPath, [path.join(__dirname, "..", "src", "server.js")], {
    env: {
      ...process.env,
      AGENT_LOCAL_BIND: "127.0.0.1",
      AGENT_UI_BEARER_TOKEN: "",
      AGENT_ID: "test-agent-reinit",
      PACKAGE_COMMAND_JOB_POLL_MS: "600000",
      CANCEL_POLL_MS: "0",
      CONTROL_PLANE_PUSH_MS: "600000",
      PM2_DISCOVERY_ENABLED: "false",
      PROCESS_DISCOVERY_ENABLED: "false",
      LOG_UPLOAD_INTERVAL_MS: "600000",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d.toString()));
  child.stderr.on("data", (d) => (out += d.toString()));
  return {
    child,
    logs: () => out,
    stop() {
      child.kill("SIGTERM");
    },
  };
}

async function main() {
  const disabledPort = 19840 + (process.pid % 300);
  const enabledPort = disabledPort + 1;
  const disabledBase = `http://127.0.0.1:${disabledPort}`;
  const enabledBase = `http://127.0.0.1:${enabledPort}`;

  const disabled = spawnAgent({
    AGENT_LOCAL_PORT: String(disabledPort),
    LOG_UPLOAD_MODE: "s3",
    LOG_UPLOAD_S3_BUCKET: "",
  });
  const enabled = spawnAgent({
    AGENT_LOCAL_PORT: String(enabledPort),
    LOG_UPLOAD_MODE: "control_plane",
    CONTROL_PLANE_BASE_URL: "http://127.0.0.1:1",
    AGENT_CONSOLE_LOG_GLOBS: "C:/definitely-missing-reinit-*.log",
  });

  try {
    await waitHealth(disabledBase, 40000);
    const off = await httpJson("GET", `${disabledBase}/v1/debug/log-upload`);
    assert.equal(off.status, 200);
    assert.equal(off.body.enabled, false);
    assert.equal(off.body.skip_cache_cleared, false);

    await waitHealth(enabledBase, 40000);
    const on = await httpJson("GET", `${enabledBase}/v1/debug/log-upload`);
    assert.equal(on.status, 200, JSON.stringify(on.body));
    assert.equal(on.body.ok, true);
    assert.equal(on.body.skip_cache_cleared, true);
    assert.ok(on.body.last_run);
    assert.equal(typeof on.body.last_run.uploaded, "number");
  } finally {
    disabled.stop();
    enabled.stop();
  }
}

test("GET /v1/debug/log-upload forces a tick", async () => {
  await main();
});
