# infra-agent-platform

## Why

Give one local, lightweight control plane for service discovery and log visibility across hosts.

## How It Works

- `@infra-agent-platform/agent-service` runs on each host (`127.0.0.1:42873`), accepts local app register/heartbeat, discovers processes, and pushes inventory to control-plane.
- `@infra-agent-platform/control-plane` receives enroll/heartbeat, stores current host/service state, and serves UI/API.
- Optional log flow: `agent-service` uploads logs either directly to S3 or through control-plane upload API.

```mermaid
flowchart LR
  App["Your app + @tgitech/app-agent-client"] -->|"register/heartbeat"| Agent["agent-service (localhost)"]
  Agent -->|"enroll + heartbeat"| CP["control-plane"]
  CP --> UI["Web UI (/ , /log-viewer)"]
  Agent -->|"log upload (s3 or control_plane)"| S3["S3 logs bucket"]
  CP -->|"read logs"| S3
```

## Install `@infra-agent-platform/control-plane` (very short)

```powershell
cd C:\work\infra-agent-platform\control-plane
npm install
copy .env.example .env
node .\src\server.js
```

Minimum `.env`:

```env
CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN=your-bootstrap-token
CONTROL_PLANE_DEBUG_TOKEN=debug-token
CONTROL_PLANE_UI_TOKEN=debug-token
CONTROL_PLANE_PORT=8090
```

Open: `http://127.0.0.1:8090/`

## Install `@infra-agent-platform/agent-service`

```powershell
cd C:\work\infra-agent-platform\agent-service
npm install
copy .env.example .env
node .\src\server.js
```

### 1) Minimum configuration

```env
AGENT_LOCAL_BIND=127.0.0.1
AGENT_LOCAL_PORT=42873
AGENT_LOCAL_TOKEN=your-local-token

CONTROL_PLANE_BASE_URL=http://127.0.0.1:8090
CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN=your-bootstrap-token
```

### 2) Configuration to monitor C++ processes

Enable process discovery in `agent-service`:

```env
PROCESS_DISCOVERY_ENABLED=true
PROCESS_DISCOVERY_CONFIG=C:\work\infra-agent-platform\agent-service\config\process-discovery.cpp.json
PROCESS_DISCOVERY_POLL_MS=5000
# PROCESS_DISCOVERY_DEBUG=basic
```

Example `process-discovery.cpp.json`:

```json
{
  "version": "1",
  "rules": [
    {
      "rule_id": "dtcad-cpp-main",
      "service_type": "api.dtcadserver.com",
      "match": {
        "process_name": "dtcadserver.exe",
        "executable_path_contains": "\\dtcad\\bin\\"
      },
      "min_instances": 1,
      "max_instances": 2,
      "tags": {
        "environment": "prod",
        "product": "dtcadserver",
        "role": "api",
        "name": "dtcad-api-main",
        "client": "internal"
      },
      "config_roots": [
        "C:\\work\\www.dtcadserver.com"
      ],
      "config_files": [
        "C:\\work\\www.dtcadserver.com\\.env"
      ],
      "log_targets": [
        { "kind": "file_glob", "value": "C:/work/www.dtcadserver.com/logs/*.log" }
      ],
      "links": [
        { "label": "Main UI", "url": "http://dev.dtcadserver.com/" },
        { "label": "Internal UI", "url": "https://dev.dtcadserver.com/internal" }
      ]
    }
  ]
}
```

Ready template in repo:

- `C:\work\infra-agent-platform\agent-service\config\process-discovery.cpp.json.example`

### 3) All configuration features

`agent-service` supports:

- Local API: `AGENT_LOCAL_BIND`, `AGENT_LOCAL_PORT`, `AGENT_LOCAL_TOKEN`
- Lease/cleanup: `LEASE_SECONDS_DEFAULT`, `NEXT_HEARTBEAT_SECONDS_DEFAULT`, `INVENTORY_CLEANUP_MS`
- Control-plane push: `CONTROL_PLANE_BASE_URL`, `CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN`, `CONTROL_PLANE_TIMEOUT_MS`, `CONTROL_PLANE_PUSH_MS`, `AGENT_ID`
- Process discovery: `PROCESS_DISCOVERY_ENABLED`, `PROCESS_DISCOVERY_CONFIG`, `PROCESS_DISCOVERY_POLL_MS`, `PROCESS_DISCOVERY_DEBUG`
- Log upload: `LOG_UPLOAD_MODE`, `LOG_UPLOAD_S3_BUCKET`, `LOG_UPLOAD_S3_REGION`, `LOG_UPLOAD_S3_PREFIX`, `LOG_UPLOAD_INTERVAL_MS`, `LOG_UPLOAD_MAX_BYTES`, `LOG_UPLOAD_VERBOSE`
- AWS fallback: `AWS_REGION`

Reference config style from `www.dtcadserver.com/.env`:

```env
AGENT_LOCAL_TOKEN=your-local-token
AGENT_SERVICE_TYPE=api.dtcadserver.com
AGENT_TAG_ENVIRONMENT=prod
AGENT_TAG_PRODUCT=dtcadserver
AGENT_TAG_ROLE=api
AGENT_TAG_NAME=dtcad-api-main
AGENT_TAG_CLIENT=internal
AGENT_LINK_MAIN_UI=http://dev.dtcadserver.com/
AGENT_LINK_INTERNAL_UI=https://dev.dtcadserver.com/internal
AGENT_LOG_GLOB=C:/work/www.dtcadserver.com/logs/*.log
```

## Use `@tgitech-backend-kit/packages/app-agent-client`

Tiny local client for auto register + heartbeat from your app to `agent-service`.

- Docs: `@tgitech-backend-kit/packages/app-agent-client/README.md`
- Quick link in repo: `C:\work\tgitech-backend-kit\packages\app-agent-client\README.md`

## Ready-to-copy env templates

- `C:\work\infra-agent-platform\control-plane\.env.example`
- `C:\work\infra-agent-platform\agent-service\.env.example`
