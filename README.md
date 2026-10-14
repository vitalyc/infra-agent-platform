# infra-agent-platform

Fleet remote operations for AWS EC2 and on-prem arena PCs: see which hosts and services are up, and install or update them through jobs. Arena machines allow outbound HTTP(S) to our domain only. On Windows, a person at the keyboard approves disruptive work.

`agent-service` is a host daemon (the same role as an SSM agent), not an LLM. Injecto control (stat) is a separate system; the Injecto Dashboard calls this platform for remote installs. Details: [`docs/PROJECT.md`](docs/PROJECT.md), [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

```mermaid
flowchart LR
  App["App + app-agent-client"] -->|"localhost"| Agent["agent-service"]
  Agent -->|"enroll + heartbeat + jobs"| CP["control-plane"]
  CP --> Portal["Operations Portal"]
  AgentUi["agent-ui"] -->|"Approve / Defer / Reject"| Agent
```

## Environments

- Production: https://infra.virtualott.com
- Dev: http://vtest.tgirb.com

## Quick start (local)

Control-plane: [`control-plane/README.md`](control-plane/README.md) — `npm install`, configure `.env`, `node src/server.js`, open `http://127.0.0.1:8090/`.

Agent: [`agent-service/docs/local-api-dev.md`](agent-service/docs/local-api-dev.md) — loopback `:42873`, enroll against the control-plane URL and bootstrap token.

S3 files: [`s3-files/README.md`](s3-files/README.md) — `npm install`, configure `.env`, `node src/server.js`, open `http://127.0.0.1:8091/`.

Sample app: [`test-app/README.md`](test-app/README.md).

Production deploy: [`deploy/README.md`](deploy/README.md).

## Repository

| Path | Role |
|------|------|
| `agent-service/` | Per-host agent |
| `agent-ui/` | Windows approval UI + launcher |
| `control-plane/` | Registry, jobs, portal |
| `s3-files/` | Operator S3 file browser (list/download; admin upload/delete) |
| `packages/` | Sources for `commands/` zips |
| `commands/` | Runtime package catalog |
| `deploy/` | Artifact build + optional manual installers |
| `docs/` | Canonical project memory |

## Canonical docs

- [`docs/PROJECT.md`](docs/PROJECT.md) — why, goals, constraints, roadmap
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — current system
- [`docs/decisions/`](docs/decisions/README.md) — ADRs
- [`docs/history/`](docs/history/README.md) — what changed when
- [`docs/diagrams/`](docs/diagrams/README.md) — extra diagrams
- [`control-plane/docs/stat-integration-api.md`](control-plane/docs/stat-integration-api.md) — Injecto control (stat): Bearer token, list packages, queue install, poll job log
- [`control-plane/docs/samples/stat-integration-sample.html`](control-plane/docs/samples/stat-integration-sample.html) — one-page sample of stat → `http://vtest.tgirb.com` (token required)
