# Operations Portal — Phase 1 Contract

Status: **Draft (agreed direction)**  
Audience: control-plane backend, portal shell, product WC authors

Related:

- Agent payload: `agent-service/docs/heartbeat-payload.md`
- Data model: `control-plane/docs/data-model.md`
- Agent API: `control-plane/docs/agent-api.md`
- Operator install integration: `control-plane/docs/operator-integration-api.md`
- Auth: `control-plane/docs/auth-service-vision.md` and [ADR-007](../../docs/decisions/ADR-007-operator-auth-ladder.md)
- System: [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md)

Phase 1 portal cutover (replace legacy `ui.js`) shipped June 2026. This file keeps the HostsView / product-WC contract. Roadmap and “why” live in [`docs/PROJECT.md`](../../docs/PROJECT.md).

---

## 1. Goals (phase 1)

Replace legacy control-plane UI (`public/index.html`, `ui.js`) with a new **Operations Portal** shell.

**In scope**

- Auth via **auth-service** (first implementation phase)
- Platform pages (React, not Web Components): **Hosts**, **Services**, **Logs**, **Jobs**
- **Hosts** expandable rows with lazy-loaded **services** + **jobs**
- **Saved views** (server-side per user) + **seed presets** (shipped in config)
- One **external product WC** pilot plugin
- Backend ingest extensions for agent metrics

**Out of scope (phase 1)**

- Dashboard landing page
- Deployments, Audit, Global search
- GPU / BB real data (show `no data` when absent)
- CDN/S3 for portal static assets
- Legacy UI support

**Added after phase 1 (metric alerts)**

- Host CPU/memory **episode ring** + portal **Alerts** page (`GET /api/v1/alerts`)
- Response includes `thresholds: { cpu_percent, memory_percent }` (from `CONTROL_PLANE_METRIC_*_THRESHOLD`)
- Hosts column `alerts` = open / 24h count with deep link to `/alerts?host=…`

---

## 2. Architecture

```
┌─ control-plane (Node) ─────────────────────────────────────────┐
│  API monolith (agent + operator routes)                         │
│  auth adapter → auth-service                                      │
│  static: portal shell build → public/portal/                    │
│  static: product bundles → public/products/{id}/  (prod)      │
└────────────────────────────────────────────────────────────────┘
         ▲                    ▲
         │                    │
   agent-service         auth-service
```

### Shell (React + Vite + TanStack Table + Tailwind)

Owns:

- Layout, sidebar, routing
- Login/session via auth-service
- Permission scope (environments, products from auth)
- Platform pages implemented **in React inside the shell**
- Product loader: dynamic `import()` + Web Component mount

Does **not** embed platform pages as Web Components.

### Product plugins (Web Components only)

- Loaded via **portal product registry** (config)
- Bundle tech: Lit, React wrapper, Handlebars, plain JS — **shell depends only on WC contract**
- **Self-contained** — no host expand row, no shared Hosts table

---

## 3. Implementation phases

| Order | Phase | Deliverable |
|-------|-------|-------------|
| **0** | Auth | CP + portal login through auth-service; `/auth/me` + scope; remove browser dependency on direct Cognito |
| **1** | Data plane | Heartbeat ingest extensions; normalized host/service read APIs |
| **2** | Shell scaffold | Vite React app, sidebar, routing, auth guard, default landing = **Hosts / All Hosts** (no Dashboard) |
| **3** | HostsPage | TanStack table, expand row, seed presets, Save as → views API |
| **4** | Platform pages | Services, Logs, Jobs |
| **5** | Product pilot | `vo-hbs-hosts` WC via registry |
| **6** | Cutover | Remove legacy `public/js/ui.js` + old index |

---

## 4. Hosts page model

### Single page component

All items under **Infrastructure → Hosts** use the **same** `HostsPage`:

- Same toolbar: Deploy Package, Columns, Save as…, search, status filter
- Same **folding expand row** (prototype `ExpandedHostRow` pattern)
- Same actions on expanded host (Deploy Package, View Logs, Services / Jobs tabs)

Difference between sub-items = **view config** only (filters, columns, sort).

### Seed presets (shipped in code/config)

| `id` | `title` | Default filters |
|------|---------|-----------------|
| `all` | All Hosts | env: all, product: all, host type: all |

Product/host-type combinations (e.g. former RenderBox Nodes / BB Machines) are user-saved views, not shipped seeds.

Seed presets are **not** stored in the views API (`owner: system`, read-only in UI).

### User saved views

- Created via **Save as…** (current filters + columns + sort)
- Persisted **server-side per user** (`ownerUserId`)
- Appear as additional Hosts sub-items in sidebar
- Editable/deletable by owner (phase 1); admin override later

### localStorage (ephemeral only)

- Last selected hosts view id
- Draft filters / column widths **before** Save
- Not source of truth for saved views

---

## 5. HostsView schema

```typescript
type HostsView = {
  id: string;              // slug, e.g. "my-renderbox-filter"
  title: string;           // display name in sidebar
  ownerUserId: string;     // from auth-service; "system" for seeds (read-only)
  pageType: "hosts";       // future: "services", etc.
  filters: {
    environments?: string[];  // omitted or [] = all
    products?: string[];
    hostTypes?: string[];       // "injecto" | "general"; omitted or [] = all
    status?: string;            // host/service status filter, "all" default
    search?: string;            // optional saved search text
  };
  columns: string[];       // column ids, order matters
  sorting?: { id: string; desc: boolean }[];
  grouping?: unknown;      // reserved
  expandedRow?: {
    defaultTab?: "services" | "jobs";
  };
  createdAt: string;       // ISO
  updatedAt: string;       // ISO
};
```

### Column ids (phase 1 baseline)

`status`, `hostName`, `os`, `cpu`, `mem`, `disk`, `gpu`, `services`, `alerts`, `lastSeen`, `agentVer`

Missing data (e.g. GPU) → display **`no data`**, do not hide column.

### UI hostname

Always show `host_facts.display_hostname` with fallback to `host_facts.hostname`.

---

## 6. Data loading

### Hosts list

- **Poll every 10–15s** (configurable; default 15s)
- Response: **hosts only** — no nested services in list payload (phase 1 target API)
- Scale: ≤200 hosts typical, ≤150 usual

### Expand row (lazy)

On first expand of `agent_id`:

1. `GET /api/v1/hosts/{agent_id}/services`
2. `GET /api/v1/ui/agents/{agent_id}/jobs?limit=50` (existing; summary mode default)

Cache in client for session until next list poll invalidates or manual refresh.

### Status model (phase 1)

- Host agent connectivity: `live` | `dead` (from heartbeat freshness)
- Service instance: `live` | `missing` | `dead` (existing CP logic)
- Metrics from `host_status.system` and `process_metrics` when ingested
- PRD `healthy` / `warning` / `critical` — **later**

---

## 7. API changes

### 7.1 Heartbeat ingest (extend existing)

Persist on service instance upsert:

| Field | Source |
|-------|--------|
| `last_started_at` | agent heartbeat |
| `process_metrics` | agent heartbeat |
| `health` | agent / app |
| `counters` | optional, store if cheap |

`host_facts` / `host_status` already merged; ensure `display_hostname`, `network.ec2`, `host_status.system` pass through.

### 7.2 New / revised operator read APIs

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/api/v1/hosts` | Host list (normalized view model, no services[]) |
| GET | `/api/v1/hosts/{agent_id}` | Host detail header |
| GET | `/api/v1/hosts/{agent_id}/services` | Lazy expand: services with metrics |
| GET | `/api/v1/services` | Services list (existing logic + metrics fields) |
| GET | `/api/v1/ui/views?type=hosts` | List saved views for current user |
| GET | `/api/v1/ui/views/{id}` | Get one view |
| POST | `/api/v1/ui/views` | Create saved view |
| PUT | `/api/v1/ui/views/{id}` | Update (owner only) |
| DELETE | `/api/v1/ui/views/{id}` | Delete (owner only) |

**Existing (reuse)**

| Path | Use |
|------|-----|
| `GET /api/v1/ui/agents/{agent_id}/jobs` | Expanded row Jobs tab |
| `GET /api/v1/ui/jobs`, `GET /api/v1/ui/jobs/{job_id}` | Jobs page |
| Log viewer APIs | Logs page |
| `POST /api/v1/jobs` | Deploy Package |

Legacy `GET /api/v1/hosts/summary` may remain during migration; portal uses new shapes only.

### 7.3 Normalized host list item (target)

```json
{
  "agent_id": "i-0a6b50f3abf56d3a3",
  "display_hostname": "reports-dev-01",
  "agent_status": "live",
  "os_family": "linux",
  "commands_platform": "AL2023",
  "tags": {},
  "metrics": {
    "cpu_percent": 1.3,
    "memory": { "total_bytes": 4026052608, "free_bytes": 2720702464, "used_bytes": 1305350144 },
    "disk": [{ "mount": "/", "total_bytes": 8510222336, "free_bytes": 3325882368, "used_bytes": 5184339968 }]
  },
  "gpu": null,
  "service_counts": { "live": 1, "missing": 0, "dead": 0 },
  "last_seen_at": "2026-06-25T15:45:46.506Z",
  "agent_version": "0.1.0"
}
```

### 7.4 Views persistence

Store in `control-plane-state.json` under `ui_views[]` (phase 1) or dedicated file later:

```json
{
  "ui_views": [
    {
      "id": "my-renderbox",
      "title": "My RenderBox",
      "ownerUserId": "user-abc",
      "pageType": "hosts",
      "filters": { "products": ["renderbox"] },
      "columns": ["status", "hostName", "cpu", "mem", "services", "lastSeen"],
      "sorting": [{ "id": "hostName", "desc": false }],
      "createdAt": "...",
      "updatedAt": "..."
    }
  ]
}
```

---

## 8. Auth-service integration (phase 0)

Portal **must** authenticate through auth-service before platform pages load.

### Minimum session shape (normalized)

```json
{
  "user": {
    "id": "user-abc",
    "display_name": "Operator",
    "email": "ops@example.com"
  },
  "groups": ["control-plane"],
  "scope": {
    "environments": ["*"],
    "products": ["*"]
  }
}
```

- `user.id` → `ownerUserId` for saved views
- `scope` → filters available chips / data visibility
- No permissive fallback in production (fail closed if auth unavailable)

Control-plane acts as BFF: browser cookies to CP, CP validates with auth-service.

---

## 9. Product Web Component registry

Config file: `control-plane/portal/products.json` (served or imported at build).

```json
{
  "products": [
    {
      "id": "hbs-hosts-pilot",
      "label": "HBS Hosts (pilot)",
      "route": "/products/hbs-hosts",
      "element": "vo-hbs-hosts",
      "bundle": "/products/hbs-hosts/index.js",
      "devBundle": "http://localhost:5176/src/hbs-hosts-page.js"
    }
  ]
}
```

### Loader behavior

1. Shell matches route → read registry entry
2. `import(devBundle)` in development when `PORTAL_DEV=1` or similar; else `import(bundle)`
3. Wait for `customElements.whenDefined("vo-hbs-hosts")`
4. Mount `<vo-hbs-hosts>` in product outlet

### WC contract (shell → product)

**Attributes / properties set by shell:**

| Name | Description |
|------|-------------|
| `api-base` | `""` (same origin) |
| `scope` | JSON string of auth scope |

**Product responsibilities:**

- `fetch(..., { credentials: "include" })` for CP APIs
- Self-contained UI and routing within product outlet
- No requirement to use HostsPage or saved views

**Optional events (product → shell):**

| Event | Detail |
|-------|--------|
| `portal-navigate` | `{ path: string }` |

### Phase 1 pilot

| Field | Value |
|-------|--------|
| Custom element | `vo-hbs-hosts` |
| Dev bundle | `http://localhost:5176/src/hbs-hosts-page.js` |
| Prod bundle | `public/products/hbs-hosts/index.js` (after build) |

---

## 10. Repository layout (proposed)

```
control-plane/
├── src/                    # existing Node API
├── portal/                 # NEW: Vite React shell
│   ├── package.json
│   ├── vite.config.ts
│   ├── products.json
│   └── src/
│       ├── main.tsx
│       ├── pages/HostsPage.tsx
│       ├── pages/ServicesPage.tsx
│       └── ...
├── public/
│   ├── portal/             # shell build output
│   └── products/           # WC production bundles
└── docs/
    └── portal-phase1-contract.md
```

Node server serves:

- `/portal/*` → shell SPA
- `/api/v1/*` → API (unchanged prefix)
- `/products/*/index.js` → WC bundles

---

## 11. Tags and filters

- Global **Environment** / **Product** chips: intersection of inventory tags and **auth scope**
- Host operator tags (`PUT /agents/{id}/tags`) — separate from app service tags
- Future tag sources via auth-service; phase 1 uses existing inventory + scope

---

## 12. Cutover

1. Ship portal at `/portal/` (or replace `/` when ready)
2. Verify auth, hosts expand, saved views, pilot WC
3. Delete legacy: `public/index.html`, `public/js/ui.js`, related modals CSS as obsolete

---

## 13. Open items (non-blocking)

- Exact auth-service HTTP endpoints (login, refresh, verify)
- Grouping in HostsView schema (reserved)

---

## 14. Acceptance checklist (phase 1)

- [ ] Login only through auth-service
- [ ] Hosts list polls every 10–15s without services embedded
- [ ] Expand row fetches services + jobs once per host per session
- [ ] Seed presets: All Hosts (product/host-type views via Save as…)
- [ ] Save as creates server-side view; appears in sidebar
- [ ] GPU column shows `no data` when absent
- [ ] `display_hostname` in host column
- [ ] Services, Logs, Jobs pages functional
- [ ] `vo-hbs-hosts` loads from registry (dev URL in dev mode)
- [ ] Legacy UI removed
