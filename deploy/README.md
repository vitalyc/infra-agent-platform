# Deploy infra-agent-platform (GitHub Actions + SSM)

Uses the **same GitHub Actions variables and flow as [auth-service](https://github.com)**:

```text
push deploy-<env>  (or workflow_dispatch)
  → resolve environment (dev, …)
  → build release.tgz → S3
  → SSM AWS-RunShellScript on EC2 → pm2 reload
```

## GitHub environment variables (per env, e.g. `dev`)

Set on **Settings → Environments → dev → Environment variables** (same as auth-service):

| Variable | Required | Purpose |
|----------|----------|---------|
| `AWS_ROLE_TO_ASSUME` | yes | OIDC IAM role ARN for deploy |
| `EC2_INSTANCE_ID` | optional | One or more instance IDs, comma-separated (overrides tag lookup) |
| `EC2_NAME_TAG` | optional | Resolve by `tag:Name` (e.g. `dev-portal-1`) |
| `INFRA_AGENT_LOCAL_PORT` | optional | Health check port (default `42873`) |

If neither `EC2_INSTANCE_ID` nor `EC2_NAME_TAG` is set, instances are discovered by:

- `tag:app` = `tgi-portal` (workflow constant `EC2_APP_TAG`)
- `tag:environment` = resolved env name (`dev`, …)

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

Or **Actions → Deploy infra-agent-platform → Run workflow** with environment `dev`.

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

- **agent-service** on all five portal hosts (PM2 `infra-agent-service`)
- **control-plane** on one host; set `CONTROL_PLANE_BASE_URL` in shared `.env`
- Optional **agent-ui** is in the tarball; enable via logon/launcher on Windows hosts only

## Post-deploy

```bash
curl -fsS http://127.0.0.1:42873/health
curl -fsS http://127.0.0.1:42873/v1/debug/control-plane
```

See [control-plane/docs/ops-checklist.md](../control-plane/docs/ops-checklist.md).

## Windows hosts

For Windows EC2, use `deploy/windows/install-agent.ps1` manually or a separate workflow. The default workflow matches auth-service (**Linux + PM2**).
