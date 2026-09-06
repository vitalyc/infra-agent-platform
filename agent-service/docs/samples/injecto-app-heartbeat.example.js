/**
 * Example: register Injecto as a local app and push FPS / board temps.
 * Run on the Injecto PC next to agent-service (loopback only).
 *
 *   set AGENT_URL=http://127.0.0.1:42873
 *   node agent-service/docs/samples/injecto-app-heartbeat.example.js
 *
 * Replace readInjectoStats() with real InjectoServer JSON parsing.
 * Current agent-service does not require a bearer token on /v1/app/*.
 */
const http = require("http");

const AGENT_URL = String(process.env.AGENT_URL || "http://127.0.0.1:42873").replace(/\/+$/, "");
const INTERVAL_MS = Number(process.env.INTERVAL_MS || 15000);

function post(pathname, body) {
  const u = new URL(pathname, AGENT_URL + "/");
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        method: "POST",
        hostname: u.hostname,
        port: u.port,
        path: u.pathname,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": payload.length,
        },
      },
      (res) => {
        let data = "";
        res.on("data", (c) => {
          data += c;
        });
        res.on("end", () => {
          if (res.statusCode >= 200 && res.statusCode < 300) resolve(data ? JSON.parse(data) : {});
          else reject(new Error(`http_${res.statusCode}:${data}`));
        });
      },
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
}

/** Stub — replace with parsing Injecto live JSON (same sources InstallatorService used). */
function readInjectoStats() {
  return {
    input_fps: 59.94,
    output_fps: 59.94,
    source_fps: 59.94,
    board_temp_c: 39,
    core_temp_c: 30,
    drop_frames: 0,
  };
}

async function main() {
  await post("/v1/app/register", {
    service_type: "injecto",
    instance_key: "primary",
    version: process.env.INJECTO_VERSION || "unknown",
    tags: { product: "injecto" },
  });
  // eslint-disable-next-line no-console
  console.log("registered injecto@primary");

  for (;;) {
    const c = readInjectoStats();
    await post("/v1/app/heartbeat", {
      service_type: "injecto",
      instance_key: "primary",
      version: process.env.INJECTO_VERSION || "unknown",
      counters: c,
      tags: { product: "injecto" },
    });
    // eslint-disable-next-line no-console
    console.log("heartbeat", c);
    await new Promise((r) => setTimeout(r, INTERVAL_MS));
  }
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});
