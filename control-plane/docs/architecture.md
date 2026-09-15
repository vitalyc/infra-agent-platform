# control-plane Architecture

Local notes for this service. Current system: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md). Decisions: [`docs/decisions/`](../../docs/decisions/README.md).

## Runtime

- Entry: `src/server.js` (`npm start`)
- Default port `CONTROL_PLANE_PORT` (8090 in config; deploy health may use 80 — see deploy README)
- Store: in-memory + `CONTROL_PLANE_STATE_FILE` JSON flush. See [`data-model.md`](data-model.md).
- Portal: Vite app built to `public/portal/`
- Agent HTTP contract: [`agent-api.md`](agent-api.md)
- Operator integration (packages, install job, status/log, host lookup): [`operator-integration-api.md`](operator-integration-api.md)
- Injecto control (stat) HTML sample (Bearer → `http://vtest.tgirb.com`): [`samples/injecto-package-install.html`](samples/injecto-package-install.html)
- Ops: [`ops-checklist.md`](ops-checklist.md)

## This process owns

- Agent enroll / heartbeat / assignments / job ingest
- Operator portal APIs, tags, views, alerts
- Package catalog (disk or S3) and Injecto version/model S3 proxy
- Log object read/write to S3
- Reverse-proxy of `/api/v1/files*` to the sibling `s3-files` process (`S3_FILES_ORIGIN`) for the portal WC (`/products/s3-files`)

It does **not** dial managed hosts. Templates, desired-tags pull, and a relational DB are not implemented.
