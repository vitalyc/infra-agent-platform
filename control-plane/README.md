# control-plane (MVP)

Minimal server for integration testing:

- `POST /api/v1/agents/enroll`
- `POST /api/v1/agents/{agent_id}/heartbeat`
- `GET /api/v1/debug/hosts` (debug view)
- `GET /api/v1/hosts/summary` (compact host -> services view)
- `GET /api/v1/services/list` (flat services dataset)
- `GET /api/v1/environments/list` (services with resolved environment)
- `PUT /api/v1/agents/{agent_id}/tags` (set host tags)
- `PUT /api/v1/agents/{agent_id}/services/tags` (set tags for a service instance)
- `PUT /api/v1/agents/{agent_id}/services/metadata` (set product/client grouping + external links)
- `GET /api/v1/agents/{agent_id}/services/logs` (read log snapshot from S3: full file or tail; requires S3 env on control-plane)
- `GET /api/v1/agents/{agent_id}/services/log-files` (list log object basenames under the service prefix in S3)
- `GET /log-viewer` (standalone log viewer page; opened from main UI **Logs** button)
- `GET /api/v1/tags/hosts` (hosts with tags and services)

Agent API auth notes:

- `POST /api/v1/agents/enroll` requires `Authorization: Bearer <CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN>`
- `POST /api/v1/agents/{agent_id}/heartbeat` requires an agent `control_token` from enroll
- `control_token` is short-lived and rotates before expiry; agent should replace it when returned in heartbeat response

UI auth notes:

- If `COGNITO_POOL_ID` and `COGNITO_CLIENT_ID` are set, UI/API auth uses Cognito cookies (`/auth/login`, `/auth/me`, `/auth/refresh`, `/auth/logout`).
- UI/API access requires membership in `COGNITO_ADMIN_GROUP` (default `ADMIN`).
- If Cognito env vars are not set, legacy bearer-token auth remains available via `CONTROL_PLANE_UI_TOKEN` / `CONTROL_PLANE_DEBUG_TOKEN`.

## Run

```powershell
cd C:\work\infra-agent-platform\control-plane
# Edit .env (or set ENV_FILE to another file), then:
node .\src\server.js
```

Serves the **built** portal bundle from `public/portal/`. If you changed anything under
`portal/src/`, run `npm run build:portal` or the bundle stays stale (see Develop below).

Open UI:

- [http://127.0.0.1:8090/](http://127.0.0.1:8090/)
- Log viewer (new tab): **Logs** on Services / Environment rows, or [http://127.0.0.1:8090/log-viewer?agent_id=Host1&service_type=RenderBox&instance_key=...](http://127.0.0.1:8090/log-viewer) (query params required)
- Health/config trace: [http://127.0.0.1:8090/health](http://127.0.0.1:8090/health)

## Develop (hot reload)

Two terminals. Server restarts on `src/**` changes; portal hot-reloads on `portal/src/**` changes.

```powershell
# terminal 1 — control-plane API on :8090, restarts itself on file change
cd C:\work\infra-agent-platform\control-plane
npm run dev

# terminal 2 — Vite dev server on :5175 with HMR
cd C:\work\infra-agent-platform\control-plane
npm run dev:portal
```

Then work at **[http://127.0.0.1:5175/portal/](http://127.0.0.1:5175/portal/)** — not `:8090`.

`:5175` serves the portal from source and proxies everything else to `:8090`
(`/api`, `/auth`, `/products`, `/login`, `/log-viewer`, `/log-upload-viewer`, `/css`, `/js`,
`/favicon.png` — see `portal/vite.config.ts`). Cookies work because browsers ignore the port,
so the session set by `:8090` is sent to `:5175`.

`:8090` keeps serving the last **built** bundle, so it will look stale during development —
that is expected. `npm run build:portal` before committing or deploying.

`npm run dev` requires Node ≥ 18.11 (`--watch`). agent-service has the same script.

Key env vars:

- `CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN` (required; enroll auth shared with agent-service)
- `CONTROL_PLANE_CONTROL_TOKEN_TTL_SECONDS` (default `900`)
- `CONTROL_PLANE_CONTROL_TOKEN_ROTATE_BEFORE_SECONDS` (default `120`)
- `AWS_REGION` (for Cognito + S3 integrations)
- `COGNITO_POOL_ID` (optional; enables Cognito UI auth when set with client ID)
- `COGNITO_CLIENT_ID` (optional; enables Cognito UI auth when set with pool ID)
- `COGNITO_CLIENT_SECRET` (optional; only if your Cognito app client uses a secret)
- `COGNITO_ADMIN_GROUP` (default `ADMIN`)
- `COGNITO_COOKIE_SECURE` (default `false`; set `true` behind HTTPS)

UI features:

- 3 screens: Hosts / Services / Environment
- DataTables sorting/search/paging on each screen
- global environment checkbox filter in the top-right tabs area (applies to all screens)
- service metadata editor button on Services/Environment screens (group + links)

Service status behavior:

- `live`: service is present in current agent heartbeat snapshot
- `missing`: service disappeared recently
- `dead`: service has been missing longer than `CONTROL_PLANE_SERVICE_DEAD_TIMEOUT_MS`
- removed from view after `CONTROL_PLANE_SERVICE_CLEANUP_TIMEOUT_MS`

Persistence behavior:

- control-plane loads state from `CONTROL_PLANE_STATE_FILE` at startup
- state is flushed periodically by `CONTROL_PLANE_STATE_FLUSH_MS`
- host tags, service tags, product/client grouping, and links survive restart

## Logs in S3 (optional)

Set the same bucket/prefix as on `agent-service` (`LOG_UPLOAD_S3_*`):

- `CONTROL_PLANE_LOGS_S3_BUCKET` — if unset, `GET .../services/logs` returns `503 logs_s3_not_configured`
- `CONTROL_PLANE_LOGS_S3_REGION` or `AWS_REGION`
- `CONTROL_PLANE_LOGS_S3_PREFIX` (default `infra-agent-logs`)

Example (tail, plain text):

`GET /api/v1/agents/{agent_id}/services/logs?service_type=RenderBox&instance_key=C%3A%5CRBJobber&file=app.log&mode=tail&lines=200&max_bytes=1048576`

- `mode=full` — whole object up to `max_bytes` (from start); if larger, returns the last `max_bytes` with `X-Log-Truncated: true`
- `mode=tail` — reads a trailing window of at most `max_bytes`, then returns the last `lines` lines
- `format=json` — JSON body with `content` field instead of raw text

## Check hosts view

```powershell
Invoke-RestMethod -Method Get `
  -Uri "http://127.0.0.1:8090/api/v1/debug/hosts" `
  -Headers @{ Authorization = "Bearer sample-ui-token-dev" }

Invoke-RestMethod -Method Get `
  -Uri "http://127.0.0.1:8090/api/v1/hosts/summary" `
  -Headers @{ Authorization = "Bearer sample-ui-token-dev" }

Invoke-RestMethod -Method Put `
  -Uri "http://127.0.0.1:8090/api/v1/agents/Host1/tags" `
  -Headers @{ Authorization = "Bearer sample-ui-token-dev" } `
  -ContentType "application/json" `
  -Body '{"tags":{"environment":"prod","role":"render","name":"host1-main"}}'

Invoke-RestMethod -Method Put `
  -Uri "http://127.0.0.1:8090/api/v1/agents/Host1/services/tags" `
  -Headers @{ Authorization = "Bearer sample-ui-token-dev" } `
  -ContentType "application/json" `
  -Body '{"service_type":"RenderBox","instance_key":"C:\\RBJobber","tags":{"environment":"prod","role":"render","name":"rb-main"}}'

Invoke-RestMethod -Method Put `
  -Uri "http://127.0.0.1:8090/api/v1/agents/Host1/services/metadata" `
  -Headers @{ Authorization = "Bearer sample-ui-token-dev" } `
  -ContentType "application/json" `
  -Body '{"service_type":"RenderBox","instance_key":"C:\\RBJobber","group":{"product":"RenderSuite","client":"ClientA"},"links":[{"label":"Service UI","url":"https://example.local/renderbox"},{"label":"Grafana","url":"https://grafana.local/d/renderbox"}]}'
```

