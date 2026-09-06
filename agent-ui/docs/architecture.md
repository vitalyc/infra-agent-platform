# agent-ui Architecture

Windows-only helper for interactive users responding to disruptive operations. System: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md). Approval policy: [ADR-006](../../docs/decisions/ADR-006-operator-gate-and-auto-accept.md). Job sequence: [`docs/diagrams/job-approval.md`](../../docs/diagrams/job-approval.md).

## Runtime Model

- started at user logon via **one** All Users Startup shortcut (`InfraAgentUI.lnk` → `start-hidden.ps1`)
- `start-hidden.ps1` starts exactly two Node processes: `poll-open.mjs` and `session-tasks.mjs` (single-instance named pipes; a second start exits)
- Do not also register an ONLOGON scheduled task — that duplicated the pair (6–7 `node.exe` with PM2)
- Idle polls must **not** spawn PowerShell: `releaseAgentUiTopmost` runs only after a real window raise. Previously every 2s idle tick spawned `Add-Type` + `Get-Process`, which is why CPU looked fine before login (no launcher) and jumped to 80–90% after login.
- Window-title PowerShell (`Get-Process msedge,chrome`) runs only when the last known browser PID is gone, not every few seconds while the window is still open.
- `start-hidden.ps1` must not use CIM; leftover launcher Node PIDs are stopped via pid files + a timed WMIC helper so logon does not leave extra `powershell.exe` in Task Manager.

## Main Responsibilities

- show pending install/restart prompts
- allow `approve`, `defer`, `cancel`
- for **injecto_recipe**: show a concrete step list (downloads / runs / registry); allow **Prepare** (download-only prefetch) then a second Approve to run
- allow restart abort before forced shutdown executes
- show basic context for the pending action

### Prepare vs Defer (recipes)

| Action | Effect |
|--------|--------|
| **Approve** | Run the full recipe (or remaining steps after Prepare) |
| **Prepare** | Materialize download-only steps now; keep extracts in-process; re-prompt Approve/Reject (no Defer on second prompt) |
| **Defer** | Snooze/requeue with **no** download (same as before) |
| **Reject** | `user_rejected` on control plane |

Prepare does not persist cache across Defer/requeue — leaving the job process drops in-memory extract reuse.

## Interaction Model

Possible states:

- idle
- pending user decision
- deferred
- approved
- cancelled
- restart scheduled

## Local Communication

Transport:

- `localhost HTTP`

The UI should not communicate with the control plane directly.

Suggested local endpoints on `agent-service`:

- `GET /v1/ui/pending-actions`
- `POST /v1/ui/postpone-queue` (snooze **entire** pending queue in the UI only; all jobs still awaiting decision)
- `POST /v1/ui/actions/{id}/approve`
- `POST /v1/ui/actions/{id}/defer`
- `POST /v1/ui/actions/{id}/cancel`
- `GET /v1/ui/session-tasks` — pending HKCU / user-session tasks (Injecto registry_set)
- `POST /v1/ui/session-tasks/{id}/complete` — ACK from session helper
- `POST /v1/ui/restart/abort`

The **approve UI** (`public/app.js`) stays decision-only. HKCU writes are handled by `launcher/session-tasks.mjs` via `reg.exe` (started from `start-hidden.ps1` alongside the approve poller).

Install and update prompts for **package command** jobs use the same approve / defer / cancel model; see [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md).

## Security

- loopback only
- local auth token or UI-specific token
- no secrets displayed in UI

## UX Principles

- keep prompts short and clear
- always show affected service or host action
- show consequences of defer/cancel where relevant
- prefer safe default actions

## Operator machine (no manual URL)

The HTML UI is still served at `/v1/ui/`, but the operator should **not** rely on remembering a URL.

Use the **launcher** (runs in the **interactive user** session, not as SYSTEM):

```powershell
cd C:\work\infra-agent-platform\agent-ui
# PowerShell: use $env:… — CMD-style `set VAR=value` does not set env vars for Node child processes.
$env:INFRA_AGENT_UI_BEARER_TOKEN = 'sample-agent-ui-token-dev'
npm run launcher
```

If you skip `$env:…`, the launcher tries to read **`AGENT_UI_BEARER_TOKEN`** from `agent-ui\.env` or `..\agent-service\.env` (repo layout).

- Polls `GET /v1/ui/pending-actions` on `INFRA_AGENT_SERVICE_URL` (default `http://127.0.0.1:42873`).
- When a **new** pending action appears, opens **Microsoft Edge** or **Chrome** in **`--app=`** mode (single window, app-like frame) pointing at `/v1/ui/`.
- While the **same** pending action(s) remain visible, the launcher avoids opening another `--app=` window if **Edge or Chrome is already running** with that UI URL in a process command line (Windows `Win32_Process` probe), or if a browser window title still matches **`INFRA_AGENT_UI_WINDOW_TITLE_MATCH`** (default `infra-agent-ui`) when Edge omits the URL from child processes. The spawned child PID alone is unreliable because the browser often hands off to another process.

**Startup:** create a shortcut in `shell:startup` that runs `node ...\agent-ui\launcher\poll-open.mjs` (or `npm run launcher` with a wrapper `.cmd` that sets env). Same bearer token as `AGENT_UI_BEARER_TOKEN` on `agent-service`.

For a fully native dialog (no browser at all), replace this launcher with a small **WinForms / WPF / Electron** app that calls the same HTTP API — the contract stays the same.

## Local URL (MVP)

`agent-service` serves static assets and JSON from **`http://127.0.0.1:<AGENT_LOCAL_PORT>/v1/ui/`** (default port from `AGENT_LOCAL_PORT`, usually `42873`).

- `GET /v1/ui/pending-actions` — returns `actions` (tasks blocked on **this** machine for approval), `queued_package_jobs` (same agent’s `package_command` jobs still **`queued`** on the control plane — agent runs **one** at a time, so these appear after the current approval), `awaiting_ui_count`, `queued_control_plane_count`, `total_package_backlog`, `awaiting_fingerprint` (all job ids for launcher), optional queue snooze fields, …
- `POST /v1/ui/actions/{id}/approve|defer|cancel|prepare` — resolve one task (`cancel` = reject / `user_rejected` on control plane; `prepare` = recipe download-only prefetch, then a new pending action).
- `POST /v1/ui/postpone-queue` — body `{ "minutes": 10 }` (1..120): hide **all** pending cards for that duration **without** resolving any job (operator snooze; control plane unchanged).

The HTML shell lives in-repo at `agent-ui/public/` and is injected with bootstrap JSON at serve time.

## Initial MVP

- background helper at logon
- polling for pending actions
- simple prompt window
- approve/defer/cancel actions
- restart abort action
