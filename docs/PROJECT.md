# Project Overview

> Canonical source for project purpose, goals, scope, and high-level state.

## Project name

infra-agent-platform

## Problem

Operations teams need to **see** which services run on which hosts, and **install or update** services and drivers, across AWS EC2 and on-prem arena PCs.

Those arena machines sit behind customer firewalls: **no inbound SSH, WinRM, or RDP**. Egress is often allowed only to **one of our domains**. A running video pipeline may be a live broadcast or a bench test — **the host cannot tell the difference**.

The previous answer, `Installator.exe` / `InstallatorService`, could install Injecto locally on one PC. It did not give a fleet picture, job history, or an auditable record of which driver is on which box.

Existing tools assume either inbound access (Ansible/Chef/SSH) or watch-only monitoring (Datadog). SSM works on our EC2 but not on arena PCs that cannot reach SSM endpoints. None of them install our drivers through a single outbound channel with a person at the keyboard.

## Goals

- One outbound channel from each host to our control plane (enroll, heartbeat, jobs).
- Fleet inventory: hosts, services, logs, host facts (including Injecto GPU / Bluefish / Medialook when present).
- Remote install/update/restart via jobs, without remote login.
- Windows operator gate for disruptive work: approve, defer, or reject.
- Extensibility without an agent release: app-agent-client, process-discovery rules, command packages, Script Maker recipes.

## Non-goals

Documented operating laws (do not reverse without a new ADR):

- **No automatic on-air interlock.** FPS / “on air” is telemetry for humans, not a lock. The host cannot distinguish a match from a test.
- **No paging.** The Alerts page is CPU/memory episode history. There is no Slack, webhook, or SNS.
- **No pre-signed S3 URLs** to arena hosts. Artifact bytes flow through control-plane.
- **No parallel install jobs** on one host.
- **No unattended retry of a half-applied driver install.** Retry reporting, not execution.
- **No generic multi-tenant plugin framework** while Injecto is hardcoded through collectors and portal fields. This is a TGI fleet tool; Injecto is the flagship product.
- Config file content snapshots, templates-per-`service_type`, and key-pair host identity are **not** product goals for the current release (they appear in older design notes; they are not implemented).

## Users / operators

- **DevOps / operators** — queue jobs, watch inventory, logs, and job stdout in the Operations Portal. The same people can browse a configured S3 prefix in `s3-files` (download; admins also upload/delete).
- **On-site Windows operator** — the person at the arena PC. They are the safety mechanism for disruptive installs. They may postpone or reject. They cannot interrupt an update that has already started.

## Core capabilities

| Capability | Status |
|------------|--------|
| Host + service inventory (heartbeat push) | Implemented |
| Three discovery sources: app-agent-client, PM2, process-scan rules | Implemented |
| Tag-based grouping and portal views | Implemented |
| Log collection (direct S3 or via control-plane) | Implemented |
| Package/command jobs (`package_command`) | Implemented |
| Injecto recipe jobs (`injecto_recipe`) + Script Maker | Implemented |
| Windows approve / defer / reject via `agent-ui` | Implemented |
| Operator cancel (`queued` / `awaiting_user` immediate; in-flight waits for agent) | Implemented |
| Host CPU/memory episode Alerts page | Implemented (no notifiers) |
| Operator S3 file browser (`s3-files`) | Implemented (list/download; admin upload/delete) |
| Durable approval state (survives agent restart) | Not implemented (RAM-only) |
| Staging vs execute / blackout windows | Not implemented |
| Immutable versioned artifact keys | Not implemented (overwrite-in-place exists) |

## Constraints

1. Machines process live camera video during sports events, but a running pipeline is often a system test.
2. **“On air” informs DevOps. It must not block jobs by itself.**
3. **The operator is always asked** on Windows for disruptive jobs. They are the only party who knows whether this moment is a real match.
4. The operator may postpone or reject, but **cannot interrupt an update that has already started**.
5. If **no operator answers**, the default is **yes, proceed** (`user_approval_auto_accept_on_timeout` defaults true). Intended behavior. See [ADR-006](decisions/ADR-006-operator-gate-and-auto-accept.md).
6. DevOps must see the install queue and be able to cancel work that has not passed the point of no return.
7. **No pre-signed S3.** All artifact bytes through control-plane. See [ADR-003](decisions/ADR-003-control-plane-artifact-proxy.md).
8. Pre-staging (download off-hours, execute later) is wanted, not built.
9. Target scale: **50–200 hosts, multi-arena.** Current persistence is a JSON state file, unproven at that scale.

## Success criteria

- Operators can answer “which hosts are alive and what runs on them?” without logging into the box.
- A driver or service install can be queued from the portal, delivered outbound, gated on Windows, and leave stdout + a terminal job record.
- Arena hosts never need inbound ports from control-plane.
- A deferred job is a snooze (`retry_after`), not a silent cancel.

## Current state

Shipped as **control-plane / agent-service / agent-ui 2.1.3** (September 2026).

- Control-plane + Operations Portal on a dedicated EC2 host (PM2).
- `agent-service` on Linux and Windows hosts (PM2 via GitHub Actions → S3 → SSM).
- Injecto Installator replacement is in **dual-run**: portal recipes exist; some sites still run `InstallatorService`.
- Approval waiters live in agent-service RAM. An agent restart during `awaiting_user` can wedge that host (single in-flight job).
- `state.json` is flushed whole-file every few seconds. Job history is retained with caps (`CONTROL_PLANE_JOB_RETENTION_*`).
- `s3-files/` is a sibling Node service (default `:8091`) for operator S3 browse, including versioned Windows installer zips (Products → S3 Files, default root Agent installer). Own GHA workflow **Deploy s3-files** to `/opt/s3-files` on the control-plane EC2 — not inside the control-plane tarball. The portal WC is copied into the control-plane artifact at build time.

## Near-term roadmap

Ordered from the July 2026 improvement plan, minus items already shipped (defer-as-requeue, debug-token default removed, operator cancel):

1. Tests around approve / postpone / reject / timeout / cancel.
2. Durable approval state on control-plane (stop wedged hosts after agent restart).
3. Operator-presence signal (agent-ui poll + OS interactive session) and auto-accept audit fields.
4. Prompt quality (what runs, reboot/video impact, timeout behavior).
5. SQLite (or equivalent) instead of whole-file JSON at 50–200 hosts.
6. Stream + Range/resume + digest verify on the `s3_tree` driver path.
7. Immutable versioned artifact keys.
8. Split staging from execution; then blackout windows (schedule lives on control-plane — calendar source still unknown).
9. Merge `package_command` / `injecto_recipe` into one `steps[]` runner before more job-type features.
10. Mechanical cuts (unused alerting plumbing, product-plugin demo, inconsistent tag resolvers) once the install path is trustworthy.

Open product questions (no repository answer yet):

- Is there a match calendar the control plane can read, or are blackout windows maintained by hand?
- Require `commands.json` in every package, or keep scan-only for internal zips?
- Some installers need the interactive user session / elevation — not in the current SYSTEM/PM2 execution model.
