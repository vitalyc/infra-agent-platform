/**
 * CONTROL_PLANE_INTEGRATION_TOKEN is a machine Bearer for Injecto stat.
 * Unset or empty must never authorize. Wrong token is 401.
 */
const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const { spawn } = require("node:child_process");

const PORT = 19110 + (process.pid % 400);
const BASE = `http://127.0.0.1:${PORT}`;
const INTEGRATION_TOKEN = "test-integration-token";
const BOOTSTRAP_TOKEN = "test-bootstrap-token";

async function waitForServer(child, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE}/health`);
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
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cp-integ-")), "state.json");
  const child = spawn(process.execPath, [path.join(__dirname, "..", "src", "server.js")], {
    env: {
      ...process.env,
      CONTROL_PLANE_BIND: "127.0.0.1",
      CONTROL_PLANE_PORT: String(PORT),
      CONTROL_PLANE_UI_TOKEN: "unused-ui-token",
      CONTROL_PLANE_INTEGRATION_TOKEN: INTEGRATION_TOKEN,
      CONTROL_PLANE_CORS_ORIGINS: "*",
      CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN: BOOTSTRAP_TOKEN,
      CONTROL_PLANE_STATE_FILE: stateFile,
      CONTROL_PLANE_API_LOG: "false",
      CONTROL_PLANE_DEBUG_TOKEN: "",
      AUTH_SERVICE_BASE_URL: "http://127.0.0.1:9",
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

    const noAuth = await fetch(`${BASE}/api/v1/packages?platform=win&audience=injecto`);
    assert.equal(noAuth.status, 401, "missing bearer must be 401");

    const wrong = await fetch(`${BASE}/api/v1/packages?platform=win&audience=injecto`, {
      headers: { Authorization: "Bearer wrong-token" },
    });
    assert.equal(wrong.status, 401, "wrong bearer must be 401");

    const uiFallback = await fetch(`${BASE}/api/v1/packages?platform=win&audience=injecto`, {
      headers: { Authorization: "Bearer unused-ui-token" },
    });
    assert.equal(uiFallback.status, 401, "CONTROL_PLANE_UI_TOKEN must not pass when auth-service is configured");

    const preflight = await fetch(`${BASE}/api/v1/packages?platform=win&audience=injecto`, {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:5173",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization",
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "http://localhost:5173");

    const ok = await fetch(`${BASE}/api/v1/packages?platform=win&audience=injecto`, {
      headers: {
        Authorization: `Bearer ${INTEGRATION_TOKEN}`,
        Origin: "http://localhost:5173",
      },
    });
    assert.equal(ok.status, 200, `integration token should pass, got ${ok.status}\n${serverOutput}`);
    assert.equal(ok.headers.get("access-control-allow-origin"), "http://localhost:5173");
    const body = await ok.json();
    assert.equal(body.audience, "injecto");
    assert.ok(Array.isArray(body.packages));
    console.log("integrationToken.test.js: all assertions passed");
  } finally {
    child.kill("SIGTERM");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
