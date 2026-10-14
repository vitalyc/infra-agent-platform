# ADR-016: Production control-plane behind ALB + HTTPS

- Status: Accepted
- Date: 2026-09-16
- Related: [ADR-011](ADR-011-gha-ssm-deploy.md), [`deploy/README.md`](../../deploy/README.md)

## Context

Lab control-plane is reached as `http://vtest.tgirb.com` on a public EIP (Node on port 80). Production needed a `virtualott.com` hostname with TLS, without putting ACM on the EC2 process.

## Options considered

### Option 1 — Internet-facing ALB, ACM cert, Route53 alias (chosen)

Pros: same pattern as `dev.virtualott.com`; TLS and HTTP→HTTPS off the app; health checks; one hostname for agents, portal, and stat.

Cons: extra hop; Node must listen on a backend port (3000); instance SG must allow that port from the ALB SG only.

### Option 2 — Nginx/Caddy on the EC2 with Let’s Encrypt

Cons: another process on the 4 GiB host; cert renewal on the box; not how other virtualott apps terminate TLS.

### Option 3 — Public Node on 443 with the ACM cert

Cons: ACM certs are not installed on EC2 without export/ALB; process would bind privileged 443.

## Decision

- Public origin: `https://infra.virtualott.com`
- ALB `infra-virtualott-alb` (internet-facing, us-east-1): HTTPS 443 with ACM `*.virtualott.com` (`9ed5a8cd-96b0-4ad1-8aeb-b3a2f049937d`); HTTP 80 redirects to HTTPS
- Target group `infra-control-plane-tg`: instance `i-004c160a4b18faab9`, HTTP port **3000**, health `GET /health`
- Route53 alias `infra.virtualott.com` in zone `virtualott.com` (overrides `*.virtualott.com`)
- Host `.env`: `CONTROL_PLANE_PORT=3000`. GitHub deploy health uses `vars.CONTROL_PLANE_PORT` (must match). Agents/stat use `https://infra.virtualott.com` (no `:3000`)

Lab `vtest.tgirb.com` is unchanged.

## Why

TLS and DNS should match other VirtualOTT operator apps. The app stays a plain HTTP listener; CI still health-checks loopback.

## Trade-offs

ALB is in two AZs; the instance is in one (`us-east-1c`). A single-AZ instance outage takes the origin down. Cookie `Secure` must be on when operators use HTTPS (`COGNITO_COOKIE_SECURE=true`).

## Consequences

Do not open TCP 3000 to `0.0.0.0/0`; only the ALB security group. Deploy health is `http://127.0.0.1:3000/health`, not the public hostname.

`virtualott-infra-plane-role` must include runtime S3 on `infra-agent-platform-packages` (catalog + installer zips). Deploy-bucket-only IAM is not enough for Queue package job.
