# Deploy infra-agent-platform (GitHub Actions + SSM)

Uses the **same GitHub Actions variables and flow as [auth-service](https://github.com)**:

```text
push deploy-<env>  (or workflow_dispatch)
  → resolve environment (dev, …)
  → build release.tgz → S3
  → resolve EC2 targets, split by PlatformDetails (Linux vs Windows)
  → Linux:  SSM AWS-RunShellScript  → /opt/infra-agent + pm2
  → Windows: SSM AWS-RunPowerShellScript → C:\infra-agent + pm2
```

Release tarball contains **`agent-service/` only** (with `node_modules` and embedded `src/logs-s3.js`). Not included: `lib/`, `agent-ui/`, `control-plane/`.

Build runs `npm ci` in `agent-service` using **`@tgitech/config`** from GitHub Packages (`package.json` → `^0.3.1`).

## GitHub variables

### Workaround: repository variables (no `dev` Environment yet)

If you **cannot create** a GitHub Environment named `dev`, the workflow runs **without** `environment:` on the job. Set these under **Settings → Secrets and variables → Actions → Variables → Repository variables**:

| Variable | Required | Example / notes |
|----------|----------|-----------------|
| `AWS_ROLE_TO_ASSUME` | yes | `arn:aws:iam::988025273188:role/GithubAction-run-command-dev` |
| `EC2_INSTANCE_ID` | recommended | Comma-separated portal instance IDs (see below) |
| `DEPLOY_TARGET_ENV` | optional | `dev` — used for S3 prefix and `tag:environment` (default: branch `deploy-dev` → `dev`, or workflow input) |
| `EC2_NAME_TAG` | optional | Resolve by `tag:Name` instead of instance IDs |
| `INFRA_AGENT_LOCAL_PORT` | optional | Health check port (default `42873`) |

**Run deploy now:** Actions → **Deploy infra-agent-platform** → **Run workflow** → leave environment as `dev` (this is only a label, not a GitHub Environment).

Or push branch `deploy-dev` after variables are set.

When Environment access is granted later, add `environment: ${{ needs.resolve-env.outputs.env_name }}` to the workflow job and move variables to **Environments → dev** (same as auth-service).

### With GitHub Environment (auth-service style)

Set on **Settings → Environments → dev → Environment variables**:

| Variable | Required | Purpose |
|----------|----------|---------|
| `AWS_ROLE_TO_ASSUME` | yes | OIDC IAM role ARN for deploy |
| `EC2_INSTANCE_ID` | optional | One or more instance IDs, comma-separated (overrides tag lookup) |
| `EC2_NAME_TAG` | optional | Resolve by `tag:Name` (e.g. `dev-portal-1`) |
| `INFRA_AGENT_LOCAL_PORT` | optional | Health check port (default `42873`) |

If neither `EC2_INSTANCE_ID` nor `EC2_NAME_TAG` is set, instances are discovered by:

- `tag:app` = `tgi-portal` (workflow constant `EC2_APP_TAG`)
- `tag:environment` = resolved env name (`dev`, …)

### Search by tag: app=tgi-portal

PowerShell:

```powershell
aws ec2 describe-instances `
  --filters "Name=tag:app,Values=tgi-portal" `
  --query "Reservations[].Instances[].{Name:Tags[?Key=='Name']|[0].Value,InstanceId:InstanceId,PublicIP:PublicIpAddress,PrivateIP:PrivateIpAddress}" `
  --output table
```

Bash:

```bash
aws ec2 describe-instances \
  --filters "Name=tag:app,Values=tgi-portal" \
  --query "Reservations[].Instances[].{Name:Tags[?Key=='Name']|[0].Value,InstanceId:InstanceId,PublicIP:PublicIpAddress,PrivateIP:PrivateIpAddress}" \
  --output table
```

### DEV portal instances (comma-separated `EC2_INSTANCE_ID`)

```text
i-03c337fde87fde2f7,i-0a6b50f3abf56d3a3,i-0d3c00aca636c2d92,i-039f5b942f2fce65a,i-07ac6bb201e5b2c1d
```

## Shared infrastructure (workflow `env`, same as auth-service)

| Setting | Value |
|---------|--------|
| `S3_BUCKET` | `deployment-storage-988025273188-us-east-1-an` |
| `AWS_REGION` | `us-east-1` |
| S3 key prefix | `infra-agent-platform/<env>/<version>/` |

## Trigger deploy

```bash
git push origin deploy-dev
```

Or **Actions → Deploy infra-agent-platform → Run workflow** (input `dev` is the logical target name, not a GitHub Environment).

## Host layout (Amazon Linux, same pattern as auth-service)

| Path | Purpose |
|------|---------|
| `/opt/infra-agent/shared/.env` | Persistent config (create before first deploy) |
| `/opt/infra-agent/shared/logs/` | PM2 logs |
| `/opt/infra-agent/current/` | Symlink to active release |
| `/opt/infra-agent/releases/<version>/` | Extracted tarball |

First-time on each host:

```bash
sudo mkdir -p /opt/infra-agent/shared/logs /opt/infra-agent/releases
sudo chown -R ec2-user:ec2-user /opt/infra-agent
sudo -u ec2-user cp /path/to/agent-service/.env.example /opt/infra-agent/shared/.env
# edit CONTROL_PLANE_BASE_URL, CONTROL_PLANE_AGENT_BOOTSTRAP_TOKEN, LOG_UPLOAD_*, etc.
```

## Architecture

Control-plane vs agent placement, PM2, and CI vs optional NSSM/systemd: [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md) and [`docs/diagrams/deploy-topology.md`](../docs/diagrams/deploy-topology.md).

- **agent-service** on portal/agent hosts (PM2 `infra-agent-service`) — workflow **Deploy infra-agent-platform**
- **control-plane** on a dedicated host (PM2 `infra-control-plane`) — workflow **Deploy control-plane** and `PLANE_INSTANCE_ID`
- **agent-ui** is not in the Linux deploy package; install manually on Windows hosts if needed (`agent-ui/launcher/`)
- **s3-files** on the control-plane host (PM2 `infra-s3-files`) — workflow **Deploy s3-files**, same `PLANE_INSTANCE_ID`, `/opt/s3-files`

## Deploy control-plane

Same GitHub Actions → S3 → SSM → PM2 pattern as agent-service, but targets a **single** control-plane host.

### GitHub variables (repository)

| Variable | Required | Example / notes |
|----------|----------|-----------------|
| `AWS_ROLE_TO_ASSUME` | yes | Same OIDC role as agent deploy |
| `PLANE_INSTANCE_ID` | yes | Lab: `i-0ebd887c59201691d`. Prod: `i-004c160a4b18faab9` (`virtualott-infra-plane`) |
| `DEPLOY_TARGET_ENV` | optional | `dev` — S3 prefix `control-plane/dev/<version>/` |
| `CONTROL_PLANE_PORT` | optional | Health check port (must match host `.env`). Workflow default **80** if unset. **Prod: `3000`**. |

### IAM on the control-plane EC2 instance

The instance profile needs:

1. **`AmazonSSMManagedInstanceCore`** — so SSM Run Command works
2. **S3 read on the deploy bucket** — the on-host script runs `aws s3 cp` as the instance role (GitHub only uploads; the instance downloads)
3. **Runtime S3 for the catalog and s3-files** (same buckets as lab `DTC-Dev-NodeAppServerRole`): `infra-agent-platform-packages` (commands + installer zips), `installator-data`, script-upload prefix `tmp/script-uploads/`, and read-only `tgi-prod-models` under `models/` (`s3:ListBucket` + `s3:GetObject`). Lab inline policy: `TGI-OpsPlane-ModelsAccess`. Missing `ListBucket` on that prefix shows up in S3 Files as `internal_error`.

Lab: `DTC-Dev-NodeAppServerRole`. Prod: `virtualott-infra-plane-role` / policy `virtualott-infra-plane-rolePolicy` (v2 adds packages + installator; v1 was deploy-bucket only, so Queue package job returned `s3:ListBucket` AccessDenied).

Example (prod managed policy, truncated):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DeployArtifactsRead",
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:ListBucket"],
      "Resource": [
        "arn:aws:s3:::deployment-storage-988025273188-us-east-1-an",
        "arn:aws:s3:::deployment-storage-988025273188-us-east-1-an/control-plane/*"
      ]
    },
    {
      "Sid": "CommandsPackages",
      "Effect": "Allow",
      "Action": ["s3:ListBucket", "s3:GetObject", "s3:PutObject"],
      "Resource": [
        "arn:aws:s3:::infra-agent-platform-packages",
        "arn:aws:s3:::infra-agent-platform-packages/*"
      ]
    }
  ]
}
```

Portal agent hosts use the deploy bucket under `infra-agent-platform/*`; copy that policy from a working agent role if available.

### Trigger

**Actions → Deploy control-plane → Run workflow** (manual only). Optionally set the `environment` input (e.g. `dev`). Each deploy upserts `S3_FILES_ORIGIN=http://127.0.0.1:8091` in `/opt/control-plane/shared/.env` so the portal proxies `/api/v1/files*` to the sibling s3-files process (bind `127.0.0.1:8091`, not `localhost`, which can be IPv6).

### Host layout (`/opt/control-plane`)

| Path | Purpose |
|------|---------|
| `/opt/control-plane/shared/.env` | Persistent config (create before first deploy) |
| `/opt/control-plane/shared/data/` | State file directory |
| `/opt/control-plane/shared/logs/` | PM2 logs |
| `/opt/control-plane/current/` | Symlink to active release |
| `/opt/control-plane/current/commands/` | Job package catalog (from tarball or mount) |
| `/opt/control-plane/releases/<version>/` | Extracted tarball (`control-plane/`, `lib/`, `commands/`) |

First-time on the control-plane host:

```bash
sudo mkdir -p /opt/control-plane/shared/logs /opt/control-plane/shared/data /opt/control-plane/releases
sudo chown -R ec2-user:ec2-user /opt/control-plane
sudo -u ec2-user cp /path/to/control-plane/.env.example /opt/control-plane/shared/.env
# edit: tokens, Cognito/auth-service, S3 logs, S3_FILES_ORIGIN=http://127.0.0.1:8091, etc.
# CONTROL_PLANE_BIND is loaded/logged but not passed to listen (Node binds all interfaces when only port is set).
# CONTROL_PLANE_STATE_FILE=/opt/control-plane/shared/data/control-plane-state.json
# Hosts that reach the plane only through a reverse proxy (path prefix included):
# CONTROL_PLANE_AGENT_API_BASE_URL=https://www.virtualott.com/infra
# CONTROL_PLANE_COMMANDS_DIR=/opt/control-plane/current/commands
# Or load packages from S3 (recommended for production):
# CONTROL_PLANE_COMMANDS_S3_BUCKET=deployment-storage-988025273188-us-east-1-an
# CONTROL_PLANE_COMMANDS_S3_PREFIX=commands
# CONTROL_PLANE_COMMANDS_S3_REGION=us-east-1
# CONTROL_PLANE_COMMANDS_CACHE_MS=45000
```

S3 layout mirrors local `commands/`: `*.zip` at prefix root (cross-platform) and `{prefix}/AL2023/*.zip`, `{prefix}/win/*.zip`. Catalog index is cached in memory (default 45s); zip bytes are cached by ETag.

After control-plane is live, set on each agent host `/opt/infra-agent/shared/.env`:

```text
# lab
CONTROL_PLANE_BASE_URL=http://vtest.tgirb.com
# production (ALB; no :3000)
CONTROL_PLANE_BASE_URL=https://infra.virtualott.com
```

Public production origin is ALB + ACM ([ADR-016](../docs/decisions/ADR-016-prod-alb-https.md)): `https://infra.virtualott.com` → instance HTTP `:3000`. CI health-checks loopback, not the public name.

### Post-deploy (control-plane host)

```bash
# lab (port 80) or prod (port 3000) — use CONTROL_PLANE_PORT from .env
curl -fsS http://127.0.0.1:${CONTROL_PLANE_PORT:-80}/health
# prod public
curl -fsS https://infra.virtualott.com/health
```

## Deploy s3-files

Same GitHub Actions → S3 → SSM → PM2 pattern as control-plane, same EC2 (`PLANE_INSTANCE_ID`), different folder.

| Path | Purpose |
|------|---------|
| `/opt/s3-files/shared/.env` | Persistent config (seeded from `s3-files/env.default` on first deploy) |
| `/opt/s3-files/shared/logs/` | PM2 logs |
| `/opt/s3-files/current/` | Symlink to active release |
| `/opt/s3-files/releases/<version>/` | Extracted tarball (`s3-files/`) |

GitHub variables are the same as control-plane (`AWS_ROLE_TO_ASSUME`, `PLANE_INSTANCE_ID`, `DEPLOY_TARGET_ENV`). Optional `S3_FILES_PORT` (health check; workflow default **8091**).

**Actions → Deploy s3-files → Run workflow**. Health: `http://127.0.0.1:8091/health`. Control-plane proxies portal `/api/v1/files*` to `S3_FILES_ORIGIN` (default `http://127.0.0.1:8091`).

Build `npm ci` needs GitHub Packages auth for `@tgitech/config`. `GITHUB_TOKEN` cannot read that package (cross-repo). The workflow copies `agent-service/.npmrc` (same token control-plane deploy already uses). The token is not included in the release tarball.

S3 keys: `control-plane/<env>/s3-files/<version>/` (not top-level `s3-files/`). GitHub OIDC can write a new prefix; the instance profile on `PLANE_INSTANCE_ID` often cannot. Nested under `control-plane/*` matches the GetObject already required for control-plane deploys. SSM `aws s3 cp` as the instance role with **403 HeadObject** means the object prefix is outside that policy.

Installer downloads for operators: `http://vtest.tgirb.com/portal/agent-install` → Products → S3 Files (Agent installer root).

### Troubleshooting SSM deploy

If `SendCommand` fails with **InvalidInstanceId** / **Instances not in a valid state for account**, or the **Validate EC2 instances for SSM** step fails:

EC2 tags (`app` / `environment`) only control **discovery**. Deploy still requires each host to be an **Online** Systems Manager managed node.

1. **Wrong account or region** — workflow uses IAM role in `988025273188` and `us-east-1`. Confirm the instance id exists there.
2. **Instance stopped** — start it in EC2 console or `aws ec2 start-instances`.
3. **No IAM instance profile** — attach the same role as other agent hosts (must include `AmazonSSMManagedInstanceCore` + S3 read on the deploy bucket).
4. **Not SSM-managed** — SSM Agent running + profile attached; wait until Fleet Manager shows **Online**:
   ```bash
   aws ssm describe-instance-information --region us-east-1 \
     --filters Key=InstanceIds,Values=i-xxxxxxxx
   ```
   Empty result = not registered with Systems Manager.
5. **Onboarding a new host without blocking others** — temporarily remove `app`/`environment` tags from that instance, or set repo variable `EC2_INSTANCE_ID` to the Online IDs only; re-add tags after Fleet Manager shows Online.

Agent, control-plane, and s3-files deploy workflows all validate SSM before `send-command`.

## Post-deploy (agent hosts)

```bash
curl -fsS http://127.0.0.1:42873/health
curl -fsS http://127.0.0.1:42873/v1/debug/control-plane
```

See [control-plane/docs/ops-checklist.md](../control-plane/docs/ops-checklist.md).

## Windows hosts

The **Deploy infra-agent-platform** workflow auto-detects OS via EC2 `PlatformDetails` and deploys:

| OS | SSM document | Install root | Process manager |
|----|--------------|--------------|-----------------|
| Linux / UNIX | `AWS-RunShellScript` | `/opt/infra-agent` | PM2 |
| Windows | `AWS-RunPowerShellScript` | `C:\infra-agent` | PM2 (`C:\pm2`) |

Same `release.tgz` artifact is used on both. Host scripts: `.github/scripts/deploy_ec2.sh` (Linux), `.github/scripts/deploy_ec2.ps1` (Windows).

**Windows first-time prerequisites** (before CI deploy):

1. SSM Agent + instance profile with `AmazonSSMManagedInstanceCore` and S3 read on the deploy bucket  
2. Node.js + PM2 Windows install (`pm2-windows/install` → `C:\pm2`)  
3. `C:\infra-agent\shared\.env` (create from `agent-service/.env.example`)

Optional manual NSSM-based installer (not used by CI): `deploy/windows/install-agent.ps1`.
