/**
 * One-shot local test: enroll → sync installator version tree via manifest + objects.
 * Usage: node scripts/try-download-batcher.js [VersionName]
 */
const fs = require("fs");
const path = require("path");
const http = require("http");
const os = require("os");
const { runPackageCommandJob } = require("../src/packageCommandJobRunner");

const version = String(process.argv[2] || "Batcher").trim();
const base = "http://127.0.0.1:8090";
const bootstrap = process.env.CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN || "sample-bootstrap-token-dev";
const agentId = process.env.AGENT_ID || os.hostname();

function requestJson(method, urlStr, token, body, timeoutMs) {
  const u = new URL(urlStr);
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload = null;
  if (body != null) {
    payload = Buffer.from(JSON.stringify(body));
    headers["Content-Type"] = "application/json";
    headers["Content-Length"] = String(payload.length);
  }
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        method,
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + (u.search || ""),
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString("utf8");
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch (_) {
            json = { raw: text.slice(0, 500) };
          }
          if (res.statusCode >= 400) {
            const err = new Error(`http_${res.statusCode}`);
            err.body = json;
            reject(err);
            return;
          }
          resolve(json);
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(timeoutMs || 120000, () => req.destroy(new Error("timeout")));
    if (payload) req.write(payload);
    req.end();
  });
}

async function main() {
  console.log(`[try-download] agent_id=${agentId} version=${version}`);

  const enroll = await requestJson(
    "POST",
    `${base}/api/v1/agents/enroll`,
    bootstrap,
    { agent_id: agentId, host_facts: { hostname: agentId }, public_key_fingerprint: null },
    10000,
  );
  const token = enroll.control_token;
  if (!token) throw new Error("enroll_missing_control_token");
  console.log(`[try-download] enrolled ok`);

  const jobId = `local-dl-${Date.now()}`;
  const manifestUrl = `${base}/api/v1/agents/${encodeURIComponent(agentId)}/installator/versions/${encodeURIComponent(version)}/manifest`;
  const job = {
    job_id: jobId,
    type: "package_command",
    command_ref: `${version}/download`,
    package: {
      package_key: version,
      package_version: null,
      artifact: {
        kind: "s3_tree",
        source: "installator_version",
        name: version,
        url: manifestUrl,
        sha256: null,
        size_bytes: null,
      },
    },
    entry: {
      relative_path: ".",
      kind: "download_only",
      run: false,
      argv_extra: [],
    },
    policy: { require_user_approval: false },
    timeout_seconds: 7200,
  };

  console.log(`[try-download] runPackageCommandJob job=${jobId} manifest=${manifestUrl}`);
  const t0 = Date.now();
  const result = await runPackageCommandJob({
    job,
    agentId,
    controlPlaneBaseUrl: base,
    controlToken: token,
    getControlToken: () => token,
    requestJson,
    timeoutMs: 600000,
    localUiBridge: null,
    skipUserApproval: true,
  });
  console.log(`[try-download] DONE in ${Date.now() - t0}ms`, result);
  if (result && result.extractRoot) {
    const names = await fs.promises.readdir(result.extractRoot);
    console.log(`[try-download] files=${JSON.stringify(names.slice(0, 20))}`);
  }
  if (result && result.failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`[try-download] FAILED`, e && e.message ? e.message : e);
  process.exitCode = 1;
});
