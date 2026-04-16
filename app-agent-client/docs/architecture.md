# app-agent-client Architecture

## Purpose

`app-agent-client` is a small reusable package embedded in each managed application.

Its role is to hide all local agent communication details from application code.

## Goals

- one integration style for Windows and Linux
- minimal code inside each application
- automatic register/heartbeat behavior
- non-blocking failure handling
- simple JSON-over-HTTP contract

## Responsibilities

- read local agent endpoint and auth token from config
- call local `agent-service` over `http://127.0.0.1`
- send `register` on startup
- send periodic `heartbeat`
- send `unregister` on graceful shutdown when possible
- re-register automatically if the agent forgets the instance
- suppress noisy retry logging

## Public API Shape

Suggested API:

- `createAgentClient(config)`
- `startRegistration(instanceDescriptor)`
- `updateHeartbeat(partialState)`
- `stopRegistration(reason)`

The package should own its retry loop internally.

## Configuration

Suggested inputs:

- `baseUrl`
- `token` or `tokenFile`
- `heartbeatIntervalMs`
- `requestTimeoutMs`
- `logger`
- `service_type`
- `instance_key`

## Data Sent By Applications

Minimum fields:

- `service_type`
- `instance_key`
- `display_name`
- `version`
- `pid`
- `started_at`
- `install_root`
- `config_roots`
- `config_files`
- `log_targets`

Optional fields:

- `health`
- `counters`
- `meta`

## HTTP Contract

### Register

- `POST /v1/app/register`

Response includes:

- `instance_id`
- `lease_seconds`
- `next_heartbeat_in_seconds`

### Heartbeat

- `POST /v1/app/heartbeat`

Used to refresh lease and optionally send health or counters.

### Unregister

- `POST /v1/app/unregister`

Best-effort only.

## Error Handling

- `401`: invalid local token
- `409`: unknown instance, auto re-register
- timeout / connection errors: retry with backoff

The client must never crash the host app because the agent is unavailable.

## Retry Strategy

Recommended:

- immediate `register` on startup
- exponential backoff with cap for failures
- heartbeat interval driven by server hint when available

## Security

- communicate only with loopback
- use bearer token shared with trusted local services
- do not log token values

## Non-Goals

- no direct communication with control plane
- no file tailing
- no install orchestration
- no local UI behavior
