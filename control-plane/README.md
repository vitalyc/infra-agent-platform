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
- `GET /ui/log-viewer` (standalone log viewer page; opened from main UI **Logs** button)
- `GET /api/v1/tags/hosts` (hosts with tags and services)

## Run

```powershell
cd C:\work\infra-agent-platform\control-plane
# Edit .env (or set ENV_FILE to another file), then:
node .\src\server.js
```

Open UI:

- [http://127.0.0.1:8090/ui](http://127.0.0.1:8090/ui)
- Log viewer (new tab): **Logs** on Services / Environment rows, or [http://127.0.0.1:8090/ui/log-viewer?agent_id=Host1&service_type=RenderBox&instance_key=...](http://127.0.0.1:8090/ui/log-viewer) (query params required)
- Health/config trace: [http://127.0.0.1:8090/health](http://127.0.0.1:8090/health)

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
  -Headers @{ Authorization = "Bearer debug-token" }

Invoke-RestMethod -Method Get `
  -Uri "http://127.0.0.1:8090/api/v1/hosts/summary" `
  -Headers @{ Authorization = "Bearer debug-token" }

Invoke-RestMethod -Method Put `
  -Uri "http://127.0.0.1:8090/api/v1/agents/Host1/tags" `
  -Headers @{ Authorization = "Bearer debug-token" } `
  -ContentType "application/json" `
  -Body '{"tags":{"environment":"prod","role":"render","name":"host1-main"}}'

Invoke-RestMethod -Method Put `
  -Uri "http://127.0.0.1:8090/api/v1/agents/Host1/services/tags" `
  -Headers @{ Authorization = "Bearer debug-token" } `
  -ContentType "application/json" `
  -Body '{"service_type":"RenderBox","instance_key":"C:\\RBJobber","tags":{"environment":"prod","role":"render","name":"rb-main"}}'

Invoke-RestMethod -Method Put `
  -Uri "http://127.0.0.1:8090/api/v1/agents/Host1/services/metadata" `
  -Headers @{ Authorization = "Bearer debug-token" } `
  -ContentType "application/json" `
  -Body '{"service_type":"RenderBox","instance_key":"C:\\RBJobber","group":{"product":"RenderSuite","client":"ClientA"},"links":[{"label":"Service UI","url":"https://example.local/renderbox"},{"label":"Grafana","url":"https://grafana.local/d/renderbox"}]}'
```

