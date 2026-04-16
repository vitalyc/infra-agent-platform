# app-agent-client

Local helper library for registering and heartbeating application service instances to the host `agent-service`.

It talks only to `http://127.0.0.1:42873` (loopback) and uses a shared local bearer token.

## Install

This repo uses workspace-local packages. In your application, depend on this package via your normal monorepo/workspace workflow.

## Usage

```js
const { createAgentClient } = require("app-agent-client");

const client = createAgentClient({
  // defaults are fine if you use fixed port 42873
  baseUrl: "http://127.0.0.1:42873",
  serviceType: "RenderBox",
  instanceKey: "C:\\RBJobber",

  // local shared token (pick one)
  token: process.env.AGENT_LOCAL_TOKEN,
  // or: tokenFile: "C:\\ProgramData\\agent\\local-token.txt",

  // metadata (sent on register)
  displayName: "RenderBox (prod)",
  pid: process.pid,
  version: "2.3.17",
  startedAt: new Date().toISOString(),
  installRoot: "C:\\RBJobber",
  configRoots: ["C:\\RBJobber\\config"],
  configFiles: ["C:\\RBJobber\\config\\appsettings.json"],
  logTargets: [{ kind: "file_glob", value: "C:\\RBJobber\\logs\\*.log" }],

  // optional hooks
  logger: console,
  onRegistered: (resp) => console.log("registered:", resp.instance_id),
  onError: (err) => console.warn("agent-client error:", err && err.message ? err.message : err),
});

client.startRegistration();

// optional: update heartbeat counters/status later
// client.heartbeatOnce({ counters: { jobs_in_queue: 2 } })

// on shutdown
process.on("SIGTERM", async () => {
  await client.stop();
  process.exit(0);
});
```

## Public Methods

- `startRegistration()`: register immediately and start periodic heartbeats
- `stop()`: stop the heartbeat loop and send best-effort unregister

