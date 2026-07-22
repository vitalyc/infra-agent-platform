# Infra Agent Platform Architecture

## Purpose

This repository defines a small platform for managing hosts and services across AWS and on-prem environments where managed machines can only make outbound connections to our AWS domain.

The platform supports:

- host and service inventory
- application self-registration and heartbeat
- log collection
- config file collection and controlled config updates
- scheduled install/update/restart jobs
- Windows user-aware defer/cancel flows

## Repository Layout

- `@tgitech/app-agent-client` — published from the `tgitech-backend-kit` monorepo (`packages/app-agent-client`)
- `agent-service/`
- `agent-ui/`
- `control-plane/`
- `packages/` — sources for command packages published into repo-root `commands/`
- `commands/` — runtime zip catalog for control-plane (`CONTROL_PLANE_COMMANDS_DIR`)

Each service project owns its own `docs/architecture.md`.

## High-Level Model

### Host model

Each machine runs one `agent-service`.

The agent owns:

- host identity (`agent_id`)
- local app registry
- local log/config collection
- job execution
- communication with the control plane

### Application model

Each managed application includes `@tgitech/app-agent-client`.

Applications periodically report to the local agent:

- `service_type`
- `instance_key`
- `version`
- config locations
- log locations
- optional counters and health state

This allows one host to expose multiple service instances, for example:

- `Host1 -> RenderBox, RenderBox, Syncer`

### Server model

The control plane is the source of truth for:

- host registry
- tags
- templates
- jobs
- inventory history
- audit trail

## Main Components

### 1. `@tgitech/app-agent-client`

A shared package embedded in each application (maintained in `tgitech-backend-kit`).

Responsibilities:

- connect to local `agent-service` over `localhost HTTP`
- authenticate with local shared token
- send `register`, `heartbeat`, and `unregister`
- handle retries and re-registration automatically
- avoid disrupting the host application if the local agent is unavailable

### 2. `agent-service`

Runs once per host.

Responsibilities:

- expose local HTTP API for apps and optional local UI
- maintain live service inventory
- generate and persist host identity
- push inventory, logs, file snapshots, metrics, and job results to control plane
- pull jobs, desired tags, and templates from control plane
- execute installs/restarts/config updates
- enforce Windows user-aware gating for disruptive operations

### 3. `agent-ui`

Windows-friendly helper (browser UI in MVP) used when a job sets **`require_user_approval`**.

Responsibilities:

- display pending disruptive actions to the logged-in user
- allow approve, defer, cancel, and restart abort actions
- talk only to local `agent-service` (`http://127.0.0.1:<AGENT_LOCAL_PORT>/v1/ui/` — see `agent-ui/docs/architecture.md`)

### 4. `control-plane`

Server-side backend and UI.

Responsibilities:

- registry of hosts and service instances
- tag editing and grouping
- templates per service type
- job scheduling and result tracking
- log and file ingestion
- dashboards and audit history

## Communication Flows

### Local flow: app -> agent

Transport:

- `HTTP` on `127.0.0.1`
- JSON payloads
- shared-secret bearer token

Endpoints:

- `POST /v1/app/register`
- `POST /v1/app/heartbeat`
- `POST /v1/app/unregister`

### Remote flow: agent -> control plane

Transport:

- outbound `HTTPS`
- agent-authenticated requests

Patterns:

- push: heartbeat, inventory, logs, file snapshots, job results
- pull: jobs, desired tags, template assignments, config updates

The control plane never initiates direct inbound communication to managed hosts.

## Identity Model

### Host identity

Each agent has a stable `agent_id`, derived from a locally generated key pair.

Associated host facts may include:

- AWS instance id
- ASG name
- AMI id
- region / AZ
- hostname
- OS details

### Service identity

Each service instance is identified by:

- `service_type`
- `instance_key`

The agent derives a stable host-local `instance_id` from that pair.

## Tag Model

Server-managed tags support grouping and targeting.

Examples:

- `environment`
- `role`
- `name`
- `owner`
- `stack`

Tags are managed in the control plane and consumed by jobs, UI grouping, and search.

## Templates

Templates are defined per `service_type`.

They describe:

- expected config locations
- expected log targets
- optional validation rules

Templates render against instance data reported by the app and stored by the agent.

## File Collection

The agent collects:

- tailed logs from known file paths and patterns
- config file metadata and content snapshots from allowlisted paths

Rules:

- allowlist paths only
- support file size limits
- support hashing before full upload
- support secret redaction where needed

## Jobs

The control plane schedules jobs to target:

- hosts
- tags/groups
- service instances

Examples:

- install package
- update package
- run script
- collect file
- apply config
- restart service
- restart host

The agent reports:

- state transitions
- stdout/stderr
- exit code
- duration

### Install / command packages

Install and scripted operations can be modeled as **packages** (a zip or folder artifact) containing **commands** (`.exe`, `.bat`, `.cmd`). The agent materializes the **entire package** before running a selected entry point, streams **stdout/stderr** to the control plane, and on Windows can require **user approval** via `agent-ui` before execution. See [docs/install-operations-design.md](docs/install-operations-design.md) for the full design and phased rollout plan.

## Windows User-Aware Behavior

On Windows, disruptive jobs must not unexpectedly interrupt active users.

The agent service:

- detects active user sessions
- defers disruptive work when policy requires approval
- coordinates with `agent-ui`
- can abort a scheduled restart
- can cancel running managed jobs where safe

## MVP Scope

Phase 1:

- local app register/heartbeat package
- agent local API
- host/service inventory sync to control plane
- tags and grouped host views
- basic job runner with stdout/stderr
- log collection from app-declared paths

Phase 2:

- config templates and file snapshots
- Windows UI approval flows
- restart gating and cancel/defer controls
- richer dashboards and drift reporting

Install/command package jobs (artifact layout, job lifecycle, user gate) follow the phased plan in [docs/install-operations-design.md](docs/install-operations-design.md) and can land across Phase 1–2 depending on priority.
