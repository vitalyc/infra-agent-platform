const path = require("path");

// For this MVP test app we import the local package by relative path
// to avoid monorepo tooling dependencies.
const { createAgentClient } = require(path.join(
  __dirname,
  "..",
  "..",
  "app-agent-client",
  "src",
  "index.js",
));

function getArg(name, defaultValue) {
  const prefix = `--${name}=`;
  const a = process.argv.find((x) => x.startsWith(prefix));
  if (!a) return defaultValue;
  return a.slice(prefix.length);
}

async function main() {
  const serviceType = getArg("serviceType", "RenderBox");
  const instanceKey = getArg("instanceKey", "C:\\RBJobber");
  const displayName = getArg("displayName", `${serviceType} (${instanceKey.includes("test") ? "test" : "prod"})`);
  const version = getArg("version", "0.1.0-test");
  const configRoots = getArg("configRoots", "");
  const configFiles = getArg("configFiles", "");
  const logGlob = getArg("logGlob", `${instanceKey}\\logs\\*.log`);
  const heartbeatIntervalMs = Number(getArg("heartbeatIntervalMs", "30000"));
  const requestTimeoutMs = Number(getArg("requestTimeoutMs", "1500"));
  const environment = getArg("environment", "");
  const role = getArg("role", "");
  const nameTag = getArg("nameTag", "");
  const serviceTags = {};
  if (environment) serviceTags.environment = environment;
  if (role) serviceTags.role = role;
  if (nameTag) serviceTags.name = nameTag;

  const token = process.env.AGENT_LOCAL_TOKEN;
  if (!token) {
    // eslint-disable-next-line no-console
    console.error("Missing env var: AGENT_LOCAL_TOKEN");
    process.exit(2);
  }

  const client = createAgentClient({
    baseUrl: "http://127.0.0.1:42873",
    token,
    serviceType,
    instanceKey,
    heartbeatIntervalMs,
    requestTimeoutMs,

    displayName,
    pid: process.pid,
    version,
    startedAt: new Date().toISOString(),

    // Minimal paths for the register payload; adjust for your setup.
    installRoot: instanceKey,
    configRoots: configRoots ? [configRoots] : undefined,
    configFiles: configFiles ? [configFiles] : undefined,
    logTargets: [{ kind: "file_glob", value: logGlob }],
    tags: Object.keys(serviceTags).length ? serviceTags : undefined,

    logger: console,

    onRegistered: (resp) => {
      // eslint-disable-next-line no-console
      console.log("Registered with agent-service:", resp && resp.instance_id ? resp.instance_id : resp);
    },
  });

  await client.startRegistration();

  // Keep the app alive to show heartbeats.
  // eslint-disable-next-line no-console
  console.log("test-app running. Ctrl+C to exit.");
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error("test-app failed:", e && e.message ? e.message : e);
  process.exit(1);
});

