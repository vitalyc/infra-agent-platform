# s3-files

Operator S3 file browser. Same humans as the Operations Portal (auth-service). Admins may upload and delete; everyone else may list and download.

System context: [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md). Decision: [`docs/decisions/ADR-013-s3-files-service.md`](../docs/decisions/ADR-013-s3-files-service.md). Production deploy (same EC2 as control-plane, `/opt/s3-files`): [`deploy/README.md`](../deploy/README.md#deploy-s3-files).

This service is **not** the control-plane artifact proxy and is **not** used by arena hosts.

## Run

```powershell
cd C:\work\infra-agent-platform\s3-files
# GitHub Packages auth: copy token line from agent-service/.npmrc if npm install fails
npm install
# Uses CONTROL_PLANE_* S3 vars (same as control-plane). Falls back to control-plane/.env.
node .\src\server.js
```

Open [http://127.0.0.1:8091/](http://127.0.0.1:8091/) for the standalone UI, or **Products → S3 Files** in the Operations Portal (control-plane must set `S3_FILES_ORIGIN`, default `http://127.0.0.1:8091`). Both processes need to be running for the portal page.

```powershell
npm run dev    # restart on src/ change
npm test
```

## Auth

Same ladder idea as control-plane, trimmed:

1. If `AUTH_SERVICE_BASE_URL` is set — login/refresh/me/logout via auth-service BFF (`/auth/*`). Product id default `s3-files`; `/me` also tries `control-plane` and `infra-admin` so existing portal users work.
2. Else bearer `S3_FILES_UI_TOKEN` (local/dev). Treated as admin.

Admin if any auth-service role matches `S3_FILES_ADMIN_ROLES` (default `admin,infra-admin`). Everyone else with a valid session: list + download only.

## Env

| Variable | Default | Purpose |
|----------|---------|---------|
| `S3_FILES_BIND` | `127.0.0.1` | Listen address |
| `S3_FILES_PORT` | `8091` | Listen port |
| `S3_FILES_BUCKET` / `S3_FILES_PREFIX` | unset | Optional extra root named `custom` |
| `CONTROL_PLANE_COMMANDS_S3_BUCKET` | unset | Package-job zips (`agent-service.zip`, `win/`, …). UI label: **Install packages** |
| `CONTROL_PLANE_COMMANDS_S3_PREFIX` | `commands` | |
| `CONTROL_PLANE_INSTALLATOR_DATA_S3_BUCKET` | `installator-data` | Installator versions |
| `CONTROL_PLANE_INSTALLATOR_DATA_S3_PREFIX` | `versions` | |
| `CONTROL_PLANE_MODELS_S3_BUCKET` | `tgi-prod-models` | Models |
| `CONTROL_PLANE_MODELS_S3_PREFIX` | `models` | |
| `CONTROL_PLANE_LOGS_S3_BUCKET` | unset | Logs (shown when set) |
| `CONTROL_PLANE_LOGS_S3_PREFIX` | `infra-agent-logs` | |
| `INFRA_AGENT_INSTALLER_S3_BUCKET` | `infra-agent-platform-packages` | Versioned `infra-agent-installer_*.zip` |
| `INFRA_AGENT_INSTALLER_S3_PREFIX` | `infra-agent` | |
| `S3_FILES_MAX_UPLOAD_BYTES` | 100 MiB | Upload cap |
| `S3_FILES_ADMIN_ROLES` | `admin,infra-admin` | Roles that may PUT/DELETE |
| `S3_FILES_UI_TOKEN` | unset | Bearer fallback |
| `AUTH_SERVICE_BASE_URL` | unset | Auth-service origin (trailing `/auth` stripped) |
| `AUTH_SERVICE_PRODUCT_ID` | `s3-files` | Product id for `/me` |
| `COGNITO_COOKIE_SECURE` | `false` | Set `true` behind HTTPS |

IAM on the instance role: same S3 access as control-plane for those buckets, plus `s3://infra-agent-platform-packages/infra-agent/*` for installer zips. The app still enforces RBAC (list/download vs upload/delete).

Production: GitHub Actions **Deploy s3-files** (same host as control-plane, `/opt/s3-files`). First deploy copies `env.default` to `/opt/s3-files/shared/.env`.

Keys in the API are **relative** to the selected root's prefix (`?root=commands|installator|models|logs|infra-agent`). `..` and absolute paths are rejected. `GET /api/v1/files/roots` lists configured buckets.

## API

All `/api/v1/*` routes require a session. Mutations require admin.

| Method | Path | Who |
|--------|------|-----|
| GET | `/health` | open |
| GET | `/auth/me` | session |
| POST | `/auth/login` | auth-service mode |
| GET | `/api/v1/files/roots` | any user |
| GET | `/api/v1/files?root=&prefix=` | any user |
| GET | `/api/v1/files/object?key=` | any user (download) |
| PUT | `/api/v1/files/object?key=` | admin (raw body) |
| DELETE | `/api/v1/files/object?key=` | admin |
| PUT | `/api/v1/files/prefix?prefix=` | admin (empty folder marker) |

## UI

Web Component `vo-s3-files` (same pattern as HBS Hosts). Dropdown of buckets (Agent installer first / default), folder listing, breadcrumb, download. **Queue package job** zips are not in Agent installer — pick **Install packages** (`s3://…/commands/`, plus `win/` / `AL2023/`). Admins also get upload (including drag-and-drop), new folder, and delete. Attributes: `root` (root id), `lock-root` (hide the bucket picker). Portal `/portal/agent-install` redirects to Products → S3 Files.
