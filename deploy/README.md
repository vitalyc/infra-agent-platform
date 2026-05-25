# Deploy infra-agent-platform (GitHub Actions + SSM)

Uses the **same GitHub Actions variables and flow as [auth-service](https://github.com)**:

```text
push deploy-<env>  (or workflow_dispatch)
  → resolve environment (dev, …)
  → build release.tgz → S3
  → SSM AWS-RunShellScript on EC2 → pm2 reload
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

- **agent-service** on all five portal hosts (PM2 `infra-agent-service`) — this is what the deploy tarball ships
- **control-plane** on a separate host (deployed independently); set `CONTROL_PLANE_BASE_URL` in shared `.env`
- **agent-ui** is not in the Linux deploy package; install manually on Windows hosts if needed (`agent-ui/launcher/`)

## Post-deploy

```bash
curl -fsS http://127.0.0.1:42873/health
curl -fsS http://127.0.0.1:42873/v1/debug/control-plane
```

See [control-plane/docs/ops-checklist.md](../control-plane/docs/ops-checklist.md).

## Windows hosts

For Windows EC2, use `deploy/windows/install-agent.ps1` manually or a separate workflow. The default workflow matches auth-service (**Linux + PM2**).
