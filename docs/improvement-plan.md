# Improvement plan — infra-agent-platform

Follows `docs/review-2026-07.md`, corrected for real operating constraints.

## Operating constraints (the ground truth this plan is built on)

1. Machines process live camera video during sports matches (NBA, football, baseball) — **but a running video pipeline is frequently just a system test, not a broadcast.** The host cannot tell the difference.
2. **"On air" is a status, not a lock.** It informs DevOps about machine state. It must not block anything by itself. Operators routinely close everything down and let a command run.
3. **The operator is always asked**, and is the only party who knows whether this moment is a real match.
4. The operator may **postpone** or **reject**, but **cannot interrupt an update that has already started** → hard point of no return; everything before it must be cancellable.
5. If **no operator answers**, the default is **yes, proceed**. Intended behavior.
6. **DevOps must see the install queue and be able to cancel any run.**
7. **No pre-signed S3 URLs.** NBA firewalls allow egress to *one* of our servers, so every artifact byte must flow through control-plane.
8. **Pre-staging is wanted:** download during off-hours, execute later.
9. Target scale: **50–200 hosts, multi-arena.**

### Two corrections to earlier drafts

**Auto-accept-on-timeout is correct.** The review called `auto_accept_on_timeout: true` a bug. It isn't — it is constraint #5.

**And the on-air gate I proposed in the previous draft is wrong.** Constraint #2 kills it: since FPS cannot distinguish a live NBA game from a bench test, an automatic "hold while on air" rule would block installs during the *common* case and produce false holds that DevOps then has to fight. Automatic gating on an ambiguous signal is worse than no gating.

So the safety model has exactly two authorities, and neither is the host:

- **The operator**, who knows whether it's a real match → their postpone/reject must be reliable.
- **The match schedule**, which lives in the control plane, not on the machine → blackout windows are where "real game" knowledge belongs.

`host_activity` becomes **telemetry**: shown to DevOps before queuing, and shown to the operator in the prompt so their decision is informed. It changes no branch automatically.

That deletes most of what I proposed last round. What remains is smaller and sharper.

---

## Phase 0 — Make the human decision point trustworthy

If the operator is the safety mechanism, then every path that carries their decision must actually work. Two of them currently don't.

### 0.1 Postpone must actually postpone (highest priority in the plan)

**Done (Jul 2026):** `defer` no longer writes a terminal `deferred` state. `Store.deferJob`
(`control-plane/src/server.js`) now sets `status: "queued"` + a `retry_after` timestamp +
`defer_count`, and `getAssignmentsForAgent` withholds the job from `pending_jobs` until
`retry_after` elapses while surfacing it separately via `deferred_jobs` (so it isn't simply
invisible in the meantime). Both job runners (`packageCommandJobRunner.js`,
`injectoRecipeJobRunner.js`) POST to the new `/api/v1/jobs/{id}/defer` instead of a terminal
`/result`, carrying the operator's chosen snooze length end-to-end from agent-ui through
`LocalUiBridge.defer`/`takeDeferMinutes`. A `POST /api/v1/jobs/{id}/run-now` (dual-authed: portal
operator or the owning agent's own `control_token`) clears the snooze immediately — exposed in the
portal (`retry_after`/`defer_count` display + Run now button) and locally in agent-ui's own
"Deferred" list, so DevOps and the operator who deferred the job both have a way back. See
`control-plane/docs/agent-api.md` section 6d.

Not done: repeats are still uncapped by design (deferring repeatedly during a live broadcast is a
normal, expected pattern — Cancel is the intended way out of a job being deferred indefinitely, not
an auto-escalation), and the overlapping per-job `defer` vs. whole-queue `postpone-queue`
(`localUiBridge.js`) controls were not collapsed into one — they solve different problems (one job
vs. the whole local approval queue) and collapsing them wasn't part of what was reported broken.

### 0.2 Durable approval state

Approval waiters live only in RAM (`localUiBridge.js:28-35`), and the runner posts `awaiting_user` *first*, which removes the job from the assignment queue (`server.js:773`). An agent-service restart therefore orphans the job permanently — and since only one job runs per host, every later job on that host is blocked too. There is no cancel endpoint to clear it.

Move the authoritative pending-approval state to control-plane. Then a host reboot mid-approval is a non-event, and DevOps cancel (0.4) works uniformly.

### 0.3 The prompt is the safety mechanism — make it worth reading

The operator's decision is the only real guard, and right now they are shown `command_ref`, entry path, package key, and a `Disruptive: true` boolean (`localUiBridge.js:178-187`). That is developer output, not a basis for a judgment call thirty seconds before tip-off.

The prompt should answer: what will run, **will it reboot or stop video**, roughly how long, what is running on this machine right now (FPS/service state — constraint #2's telemetry put to use), who queued it, and what happens if I do nothing and when.

Also, per constraint #4, once execution starts the card must switch to **"installing — cannot be stopped."** Never render a button that lies.

### 0.4 DevOps queue visibility + cancel (constraint #6)

There is **no cancel endpoint anywhere**; the `cancelled` terminal state is unreachable.

- `POST /api/v1/jobs/{id}/cancel`, allowed while `queued`, `staging`, `staged`, or `awaiting_user`.
- **Refused once `running`** — constraint #4. Return a clear "past point of no return" error rather than pretending.
- Portal queue view, per host: job, phase, `host_activity`, whether an approval UI is even running, `retry_after`, who queued it.

### 0.5 Operator-presence signal (so auto-accept is predictable, not surprising)

Constraint #5 means "nobody answered" silently becomes "yes." That is fine — but today nobody can tell *in advance* that a given host has no one able to answer.

- agent-service records the last `GET /v1/ui/pending-actions` poll time → is agent-ui alive?
- Add a real OS interactive-session check (`quser` / WTS). There is **no session detection anywhere in the repo** today, despite `architecture.md:248` claiming the agent "detects active user sessions."
- Report both. DevOps then sees "this host will auto-run after 10 minutes, nobody is watching it" *before* queuing.
- Optimization: no agent-ui running ⇒ nobody will ever answer ⇒ proceed after a short grace period rather than idling out the full timeout.

### 0.6 Make auto-accept auditable

Since auto-accept is deliberate, the mitigation isn't blocking — it's the record. Every auto-accepted job should carry: waited how long, agent-ui present or not, and `host_activity` at the moment of decision. If a broadcast ever does get hit, that record is the difference between a root cause and an argument.

### 0.7 Tests, before touching any of it

585 test LOC across ~22,000, with **zero** covering `packageCommandJobRunner` (684), `injectoRecipeJobRunner` (398), or `localUiBridge` (216). Every defect in 0.1–0.4 would have been caught by one test. Write the approve/postpone/reject/timeout/cancel behavior as table-driven tests first, then change the code.

---

## Phase 1 — The download path, given all bytes must cross our server

Constraint #7 makes control-plane the sole ingress for 50–200 hosts pulling driver packages. It is not currently built for that.

### 1.1 Stream instead of buffering

`readPackageZip` loads the **entire** zip into memory and `res.end(buf)` sends it (`server.js:2203-2209`, `2224-2232`). Two arenas pulling a large package simultaneously spike RSS by the full package size each.

A streaming helper **already exists** — `pipeS3BodyToResponse` (`server.js:114-135`), used on the installator/models routes. The catalog bundle route just doesn't call it. Nearly free.

### 1.2 Range + resume

Arena links are unreliable and packages are large; a failed download currently restarts from zero.

- Honor `Range` on artifact routes — the S3 plumbing already exists, used for log tailing at `server.js:3122,3173`.
- Agent side: download to `.part`, resume via `Range`, retry with backoff. `packageCommandJobRunner` has neither today.

### 1.3 Integrity on the driver path

Zips are sha256-verified (`packageCommandJobRunner.js:482-494`), but the `s3_tree` path — the one that actually delivers `InjectoSetup.exe` — checks **byte count only** (`:197-199`), while the manifest already carries `etag` (`installatorVersionsStore.js:186`) and it is ignored.

Verify per-file etag/sha plus a manifest-level digest. Control-plane computes and **caches** digests per version so it isn't rehashing on every request.

### 1.4 Immutable, versioned artifact keys

`packages/upload_all.bat` does `aws s3 cp` into one flat prefix — overwrite-in-place, no version in the key, no build ID, no signature, run from a developer laptop. `commands/pm2-windows.zip` and `commands/win/pm2-windows.zip` have already diverged (Jun 28 vs Jul 21).

The same `package_version` can mean different bytes on different days, so "which driver is on that machine in that arena" is currently unanswerable. Fix: version in the key, write-once; a published manifest per release; record the resolved digest on the job so job history *is* the audit trail.

### 1.5 Host-side content cache

Cache by digest under a fixed root. Retries, recipe steps sharing a package, and re-installs then cost no bandwidth. `packageCommandJobRunner` already has partial reuse logic (`s3TreeReuseKey`) — generalize rather than special-case.

### 1.6 Control-plane as a choke point

At 50–200 hosts: per-artifact concurrency caps, queue with backpressure, bandwidth limits so a fleet-wide rollout can't starve heartbeats in the same process. Measure first. If arenas are network-isolated anyway, a per-arena relay is the natural next step — keep the artifact API relay-shaped, but don't build it yet.

---

## Phase 2 — Pre-staging and maintenance windows

### 2.1 Split staging from execution (constraint #8)

- **Stage** — download + verify + extract. Zero operator impact, freely cancellable, can run 24/7 *including during a live match*. New states `staging` → `staged`.
- **Execute** — the irreversible part. Prompted per Phase 0, only from `staged`.

Consequences worth having: install downtime shrinks to execution time; bandwidth moves off-hours by policy rather than luck; DevOps gets "12 hosts staged, waiting for window." A dead field already anticipates this — `policy.materialize_before_user_approval` is validated and stored (`server.js:470`) and read by nothing. Repurpose it instead of deleting it.

### 2.2 Blackout windows — where "real game" knowledge actually belongs

Per constraint #2, the host can't distinguish a match from a test, but the **schedule** can. There are no windows today; jobs execute whenever polled.

Add per-host (and per-arena) maintenance windows / blackout periods on control-plane. This stops a badly-timed queue action *before* it ever reaches a machine — which is a far better place to enforce it than a heuristic on the host.

**Open question:** is there a match calendar the control plane can read (API/feed), or do windows have to be maintained by hand per arena? Automatic beats manual here, and it changes how this is built.

---

## Phase 3 — Consolidation, now that the shape is known

### 3.1 One job type with `steps[]` — do this first

`injecto_recipe` already calls `runPackageCommandJob` per step (`injectoRecipeJobRunner.js:286`), and the single-job runner carries four parameters that exist only to make it behave as a sub-step (`packageCommandJobRunner.js:272-275`). `postState` / `postResult` / `pushLog` / the approval gate are duplicated near-verbatim across both files (~140 LOC).

Do this **before** Phases 0–2 land, or requeue, durable approval, cancel, resume, and staging get implemented **four times** — once per job type. Prerequisite, not cleanup. ~700 LOC removed.

### 3.2 SQLite — Phase 1 priority at this scale

Measured: **296 KB of state for one agent.** `flushToDisk` (`server.js:921-937`) does a synchronous, pretty-printed, whole-file `writeFileSync` every 5 s while dirty — at 100 hosts, ~11 MB blocking the event loop every 5 seconds. Single-process only; `version: 3` is written but never read on load; job `log_events` accumulate inline with **no retention or pruning**.

It also directly unblocks 0.1 (`retry_after` queries), 0.2 (durable approval), 0.4 (queue views), and job retention.

### 3.3 Cuts that lose no capability

- **Alerting that never alerts** (~700 LOC): `metricEpisodes.js` + episode ring + `/api/v1/alerts` + `AlertsPage.tsx`. Zero repo-wide matches for `slack|webhook|smtp|nodemailer|SNS|notify`. Keep the ~30-line lifetime `metrics_peaks`.
- **Product plugin system** (~400 LOC + an npm package): one plugin, and `hbs-hosts-page.js:94` fetches the same `/api/v1/hosts` to render a subset of what `HostsPage` already shows.
- **Server-side saved views** (~450 LOC): one preset per page, two user views in existence.
- **`serviceConfigStore` + `service_config_update`** (~380 LOC): round-trips operator metadata through a file on the remote host so the server can display what it already knew. Keep `log_targets` — the uploader needs it locally.
- **Dead endpoints** (~150 LOC): `hosts/summary` and `tags/hosts` (byte-identical bodies), `environments/list` (UI derives it client-side), plus their store methods.
- **`/api/v1/debug/hosts` and `/api/v1/debug/jobs`** bypass `authorizeUiRequest` entirely. **Done (Jul 2026):** the `"debug-token"` default is removed — the routes now return `404 debug_routes_disabled` while `CONTROL_PLANE_DEBUG_TOKEN` is unset, and the legacy bearer fallback rejects requests when no token is configured. The routes themselves are kept for POC (they are the only way to inspect state without a session); revisit deleting them when the portal covers the same ground.

### 3.4 Tag model: one resolver

`environment` can arrive from 8 places, `product` from 7, and precedence is implemented three times inconsistently: `agentTags.js:26-33` (dead — only its own test calls it), `portalModel.js:108-116`, and client-side where `serviceProduct.ts` and `serviceGroup.ts` prefer *opposite* fields. Operator host tags win for host rows (`portalModel.js:140`) but are missing from the service-row chain (`:237`). The shipped rule file uses key `"env"` (`config/process-discovery.test-app.json:14`), which nothing reads — and both live services duly resolve to `unassigned`.

One resolver, one key, server-side. A correctness fix wearing a cleanup costume.

### 3.5 Express-ify the router

3,302 LOC with ~60 sequential `pathname.match()` blocks, two correct only by ordering luck (`hosts/summary` must precede `hosts/:id` or "summary" becomes an agent_id — nothing enforces it). Express is **already a dependency, already instantiated** (`authIntegration.js:301`). ~420 LOC removed. Do it after Phases 0–2 stop adding routes.

---

## Phase 4 — Observability aimed at the mission

Replace the alerts page nobody watches with what DevOps needs before queuing:

- **"On air now"** — which hosts have live video, per arena. Per constraint #2 this is context for a human, explicitly *not* an interlock.
- **"Install readiness"** — per host: `host_activity`, approval UI present or not, staged packages, current versions, last job outcome.

Note an inversion from the review: it listed per-service `counters` as an unused control-plane gap. They are now the telemetry behind both views, so control-plane should persist them.

---

## Deliberately not doing

- **No automatic on-air interlock.** Constraint #2. The host cannot tell a test from a broadcast; the operator and the schedule can.
- **Control-plane S3 proxying stays.** Constraint #7 makes it mandatory, not accidental. Extract into modules; leave the design alone.
- **One job at a time per host stays.** Correct for installers; `install-operations-design.md:276` agrees.
- **No automatic retry of execution.** Re-running a half-applied driver install unattended is worse than failing. Retry *reporting*, never execution — `injectoRecipeJobRunner.js:11-33` already splits this correctly; `packageCommandJobRunner` should adopt it.
- **No generic host-type plugin framework.** Injecto is already hardcoded through `hostMetrics.js:170`, `portalModel.js:182-209`, `portalViews.js:69`, `session-tasks.mjs:101-107`. Build one real extension seam later or accept this is the TGI fleet tool — but don't pay for a framework while hardcoding around it.

---

## Order of work

| # | Item | Why now |
|---|------|---------|
| 1 | ~~Remove the `"debug-token"` default; disable `/api/v1/debug/*` when unset~~ **done** | Routes kept for POC; "unset" no longer means "open" |
| 2 | **3.1 — merge job runners into one `steps[]` type** | Prerequisite: otherwise 3–7 get built four times |
| 3 | **0.7 — table-driven tests for approve/postpone/reject/timeout/cancel** | Write intended behavior down before changing it |
| 4 | **0.1 — postpone actually requeues** | The operator's main tool is broken; nothing matters more |
| 5 | **0.2 — durable approval state** | Stops permanently wedged hosts |
| 6 | **0.4 — DevOps queue + cancel** | Constraint #6; needs 0.2 |
| 7 | **0.3 + 0.5 + 0.6 — prompt quality, presence signal, auto-accept audit trail** | Makes the human decision informed and reviewable |
| 8 | **3.2 — SQLite** | Unblocks 4–6 properly at 50–200 hosts |
| 9 | **1.1–1.3 — stream, resume, verify digests** | Multi-arena reality; 1.1 is nearly free |
| 10 | **1.4 — immutable versioned artifacts** | Without it, "what is installed where" stays unanswerable |
| 11 | **Phase 2 — staging, then blackout windows** | Staging makes installs boring; windows put schedule knowledge where it belongs |
| 12 | 3.3–3.5 cuts, tag resolver, express | Mechanical; do while the above settles |
| 13 | Phase 4 views | Once 0.5's signals exist |

Steps 1–7 make the operator's decision reliable. 8–10 survive multi-arena scale on a single egress path. 11–13 keep this maintainable.
