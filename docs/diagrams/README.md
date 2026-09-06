# Architecture Diagrams

Store source-controlled architecture diagrams here when they are too large for `ARCHITECTURE.md`.

Prefer Mermaid (text, diffable, readable by agents). Keep the main overview in [`docs/ARCHITECTURE.md`](../ARCHITECTURE.md).

| File | Contents |
|------|----------|
| [job-approval.md](job-approval.md) | Windows user gate and job states |
| [deploy-topology.md](deploy-topology.md) | GitHub Actions → S3 → SSM → PM2 |
| `intro.png` / `intro.vsdx` | Presentation graphic (Visio source + PNG). The mermaid in `ARCHITECTURE.md` is the canonical connection model. |
