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
- `GET /api/v1/tags/hosts` (hosts with tags and services)

## Run

```powershell
cd C:\work\infra-agent-platform\control-plane
$env:CONTROL_PLANE_PORT="8090"
$env:CONTROL_PLANE_DEBUG_TOKEN="debug-token"
$env:CONTROL_PLANE_UI_TOKEN="debug-token"
$env:CONTROL_PLANE_SERVICE_DEAD_TIMEOUT_MS="90000"
$env:CONTROL_PLANE_SERVICE_CLEANUP_TIMEOUT_MS="600000"
$env:CONTROL_PLANE_STATE_FILE="C:\work\infra-agent-platform\control-plane\data\state.json"
$env:CONTROL_PLANE_STATE_FLUSH_MS="5000"
node .\src\server.js
```

Open UI:

- [http://127.0.0.1:8090/ui](http://127.0.0.1:8090/ui)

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

