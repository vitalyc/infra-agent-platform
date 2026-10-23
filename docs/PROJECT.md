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
- **Injecto Dashboard operators** — start Injecto package installs from the Injecto UI. That UI talks to Injecto control (stat). Stat forwards the install to this control plane. They do not use the Operations Portal for that path.

## What it covers

| Area | Scope |
|------|--------|
| Machines | AWS EC2 (Linux and Windows) and on-prem arena Windows PCs. Arena PCs allow outbound HTTP(S) to our domain only. |
| Monitor | Host liveness, service inventory (app self-report, PM2, process scan), logs, CPU/memory episode history, and Injecto host facts (GPU, Bluefish, Medialook) when that software is present. CPU/memory history has no pager. |
| Control | Install, update, and restart via jobs from the Operations Portal. On Windows the person at the machine approves, defers, or rejects disruptive work before it starts. Linux jobs skip that gate. |

`Installator.exe` / `InstallatorService` installed Injecto locally on one PC. This platform is the fleet inventory and the remote job path for that install, and for other packages on the same hosts (agent itself, Augmentor Jobber, disk cleanup, host restart, log upload).

## Injecto control (stat)

Stat is the server behind the Injecto Dashboard: the product control path for Injecto. This repository is the fleet platform underneath.

- The Injecto UI talks only to stat.
- Host inventory and job history for AWS and arena machines live here.
- When the Dashboard starts a remote package install, stat calls this control plane with `CONTROL_PLANE_INTEGRATION_TOKEN` (host lookup, Injecto package list, queue job, poll log). Contract: [`control-plane/docs/stat-integration-api.md`](../control-plane/docs/stat-integration-api.md).
- Stat and this portal may use different Cognito pools, so the two logins stay separate. See [ADR-015](decisions/ADR-015-injecto-stat-separate-idp.md).

DevOps who are not in the Injecto UI use the Operations Portal on this control plane directly.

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
| Windows Quiet Mode (portal name; cheap keepalive, Quiet Hours, Enable Quiet Mode Now; process stays up) | Implemented |
| Staging vs execute / job blackout (keep heartbeat, hold jobs only) | Not implemented |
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

Shipped as **control-plane / agent-ui 2.1.3** and **agent-service 2.1.6** (October 2026). Hosts report `agent_version` from the agent package. 2.1.5 was the Windows sleep keepalive build. 2.1.4 was the earlier full-quiet sleep build.

### Done

- Control-plane + Operations Portal on a dedicated EC2 host (PM2). Lab: `http://vtest.tgirb.com`. Production: `https://infra.virtualott.com`.
- `agent-service` on Linux and Windows. AWS hosts: GitHub Actions → S3 → SSM → PM2. Arena Windows PCs: operator runs `infra-agent-installer_<version>.zip` from the portal (Products → S3 Files). The bundle installs PM2, agent-service, and the approval UI; the agent then enrolls itself. The machine only calls out.
- Enrollment is outbound: bootstrap token, then a rotating control token. Heartbeats carry inventory. Jobs are pulled by the agent. Operators queue them in the portal, or stat queues Injecto package jobs.
- Injecto Installator replacement is in **dual-run**: portal recipes exist; some sites still run `InstallatorService`. Cutover steps: [`control-plane/docs/injecto-cutover.md`](../control-plane/docs/injecto-cutover.md).
- `s3-files/` is a sibling Node service (default `:8091`) for operator S3 browse, including versioned Windows installer zips. Own GHA workflow **Deploy s3-files** to `/opt/s3-files` on the control-plane EC2.

### Still open in the running system

- Approval waiters live in agent-service RAM. An agent restart during `awaiting_user` can wedge that host (single in-flight job).
- `state.json` is flushed whole-file every few seconds. Job history is retained with caps (`CONTROL_PLANE_JOB_RETENTION_*`). Unproven at the 50–200 host target.
- Which arenas are on the agent, and how many hosts, is not recorded in this repository.

## Near-term roadmap

Ordered from the July 2026 improvement plan, minus items already shipped (defer-as-requeue, debug-token default removed, operator cancel):

1. Tests around approve / postpone / reject / timeout / cancel.
2. Durable approval state on control-plane (stop wedged hosts after agent restart).
3. Operator-presence signal (agent-ui poll + OS interactive session) and auto-accept audit fields.
4. Prompt quality (what runs, reboot/video impact, timeout behavior).
5. SQLite (or equivalent) instead of whole-file JSON at 50–200 hosts.
6. Stream + Range/resume + digest verify on the `s3_tree` driver path.
7. Immutable versioned artifact keys.
8. Split staging from execution; then job blackout windows that keep a full heartbeat (calendar source still unknown). Windows Quiet Mode — cheap keepalive, Quiet Hours, Enable Quiet Mode Now — is implemented ([ADR-018](decisions/ADR-018-agent-sleep-windows.md)).
9. Merge `package_command` / `injecto_recipe` into one `steps[]` runner before more job-type features.
10. Mechanical cuts (unused alerting plumbing, product-plugin demo, inconsistent tag resolvers) once the install path is trustworthy.

Open product questions (no repository answer yet):

- Is there a match calendar the control plane can read, or are blackout windows maintained by hand?
- Require `commands.json` in every package, or keep scan-only for internal zips?
- Some installers need the interactive user session / elevation — not in the current SYSTEM/PM2 execution model.
