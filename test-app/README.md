# test-app (MVP)

Simple application that uses `@tgitech/app-agent-client` to `register` and send periodic `heartbeat` to the local `agent-service`.

Install the dependency once from the repo root (`file:` path points at `tgitech-backend-kit`):

```powershell
cd C:\work\infra-agent-platform\test-app
npm install
```

## Prerequisites

- `agent-service` running on the same host
- no token required for localhost calls by default

## Run

```powershell
node .\src\index.js --serviceType=RenderBox --instanceKey=C:\RBJobber
```

Optional:

- `--serviceType=RenderBox`
- `--instanceKey=C:\RBJobber_test`
- `--version=1.2.3`
- `--configRoots=C:\RBJobber\config`
- `--configFiles=C:\RBJobber\config\appsettings.json`
- `--logGlob=C:\RBJobber\logs\*.log`
- `--heartbeatIntervalMs=5000`
- `--requestTimeoutMs=1500`
- `--environment=prod`
- `--role=render`
- `--nameTag=rb-prod-1`

## Stop

`Ctrl+C`
