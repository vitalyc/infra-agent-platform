# agent-service Architecture

## Purpose

`agent-service` is the host-level runtime that connects local applications with the remote control plane.

There is one agent per host.

## Core Responsibilities

- expose local HTTP API for applications
- persist host identity and local state
- maintain active service inventory
- collect logs and file snapshots
- pull jobs and desired configuration from control plane
- execute jobs and stream results
- coordinate with `agent-ui` on Windows

## Runtime Environments

### Windows

- runs as `SYSTEM` via `NSSM`
- stores data, logs, token, and host identity locally
- enforces user-aware gating for disruptive jobs

### Linux

- runs as `systemd` service
- no GUI component required

## Main Subsystems

### Local API

Loopback HTTP server for:

- `POST /v1/app/register`
- `POST /v1/app/heartbeat`
- `POST /v1/app/unregister`
- optional local UI actions

### Host Identity

Persistent host identity:

- local key pair
- stable `agent_id`
- host facts collection

### Service Inventory

Maintains a registry of known service instances from app registrations.

Each record stores:

- service identity
- current version
- config roots/files
- log targets
- last heartbeat time
- lease expiration

Expired entries are marked inactive after TTL.

### Log Collection

Collect logs from:

- file paths declared by applications
- file templates assigned by control plane

Requirements:

- persistent offsets
- rotate/truncate handling
- batched uploads

### File Collection

Collect config file metadata and optional content.

Requirements:

- allowlist path policy
- file size limits
- hashing support
- optional redaction

### Job Runner

Support jobs such as:

- install package
- run script
- collect file
- apply config
- restart service
- restart host

The runner must capture:

- stdout
- stderr
- exit code
- duration
- cancellation state

Install operations that use **packages** (zip or folder artifacts) with per-command entry points, host-side materialization, and optional Windows user approval are described in [`docs/install-operations-design.md`](../../docs/install-operations-design.md).

### Windows Session Awareness

Before disruptive jobs:

- detect active user session
- enforce approval/defer policy
- request input from `agent-ui`
- allow restart abort when possible

## Control Plane Communication

The agent makes outbound authenticated HTTPS requests.

Pushes:

- heartbeat
- host inventory
- service inventory
- logs
- file snapshots
- job state and results

Pulls:

- pending jobs
- desired tags
- template assignments
- config operations

## Local Storage

Suggested persisted state:

- host identity
- local auth token
- service inventory cache
- file offsets
- pending jobs cache
- job logs

## Reliability

- survive reboot
- tolerate control plane outages
- retry with backoff
- keep local queue where needed
- never block hosted applications on remote availability

## Security

- listen on loopback only
- validate local bearer token
- validate and normalize all file paths
- enforce allowlists for collection and config writes
- verify package checksum before execution

## Initial MVP

- host identity
- local app register/heartbeat API
- service inventory sync to control plane
- file log collection
- basic job polling and execution
- stdout/stderr upload
