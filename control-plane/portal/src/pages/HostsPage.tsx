import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getExpandedRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type ExpandedState,
  type SortingState,
  type VisibilityState,
} from "@tanstack/react-table";
import {
  fetchHostJobs,
  fetchHostServices,
  fetchHosts,
  saveHostsView,
  type HostListItem,
  type HostServiceRow,
  type HostsView,
  type JobSnapshot,
} from "../api/client";
import { resolveServiceVersion } from "../lib/serviceVersion";
import { formatJobWhen, jobStatusClass, jobTitle } from "../lib/jobFormat";
import { buildPortalLogsUrl } from "../lib/logsUrl";

const POLL_MS = 15000;

const HOSTS_COLUMN_IDS = [
  "status",
  "hostName",
  "os",
  "cpu",
  "mem",
  "disk",
  "gpu",
  "services",
  "alerts",
  "lastSeen",
  "agentVer",
] as const;

const COLUMN_LABELS: Record<(typeof HOSTS_COLUMN_IDS)[number], string> = {
  status: "Status",
  hostName: "Host",
  os: "OS",
  cpu: "CPU",
  mem: "Mem",
  disk: "Disk",
  gpu: "GPU",
  services: "Services",
  alerts: "Alerts",
  lastSeen: "Last seen",
  agentVer: "Agent",
};

const columnHelper = createColumnHelper<HostListItem>();

function formatBytes(n?: number | null) {
  if (n == null || !Number.isFinite(n)) return "no data";
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} GB`;
}

function memPct(metrics: HostListItem["metrics"]) {
  const m = metrics?.memory;
  if (!m?.total_bytes || !m.used_bytes) return "no data";
  return `${Math.round((m.used_bytes / m.total_bytes) * 100)}%`;
}

function diskSummary(metrics: HostListItem["metrics"]) {
  const disks = metrics?.disk;
  if (!disks?.length) return "no data";
  const primary = disks[0];
  if (!primary?.total_bytes || primary.used_bytes == null) return primary.mount || "no data";
  const pct = Math.round((primary.used_bytes / primary.total_bytes) * 100);
  return `${pct}%`;
}

function visibilityFromColumnIds(columnIds: string[]): VisibilityState {
  const vis: VisibilityState = { expander: true };
  for (const id of HOSTS_COLUMN_IDS) {
    vis[id] = columnIds.includes(id);
  }
  return vis;
}

function visibleColumnIds(visibility: VisibilityState): string[] {
  return HOSTS_COLUMN_IDS.filter((id) => visibility[id] !== false);
}

function applyHostFilters(
  hosts: HostListItem[],
  viewFilters: Record<string, unknown>,
  search: string,
  statusFilter: string,
) {
  const products = Array.isArray(viewFilters.products) ? (viewFilters.products as string[]) : [];
  const environments = Array.isArray(viewFilters.environments) ? (viewFilters.environments as string[]) : [];
  const q = search.trim().toLowerCase();

  return hosts.filter((h) => {
    if (statusFilter !== "all" && h.agent_status !== statusFilter) return false;
    if (q) {
      const hay = `${h.display_hostname || ""} ${h.agent_id}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (products.length) {
      const hp = h.products || [];
      if (!products.some((p) => hp.includes(p))) return false;
    }
    if (environments.length) {
      const env = h.tags?.environment != null ? String(h.tags.environment) : null;
      if (!env || !environments.includes(env)) return false;
    }
    const savedSearch = viewFilters.search != null ? String(viewFilters.search).trim().toLowerCase() : "";
    if (savedSearch) {
      const hay = `${h.display_hostname || ""} ${h.agent_id}`.toLowerCase();
      if (!hay.includes(savedSearch)) return false;
    }
    const savedStatus = viewFilters.status != null ? String(viewFilters.status) : "all";
    if (savedStatus !== "all" && h.agent_status !== savedStatus) return false;
    return true;
  });
}

function buildDataColumns(): ColumnDef<HostListItem, unknown>[] {
  return [
    columnHelper.accessor("agent_status", { id: "status", header: COLUMN_LABELS.status }),
    columnHelper.accessor("display_hostname", {
      id: "hostName",
      header: COLUMN_LABELS.hostName,
      cell: (c) => c.getValue() || c.row.original.agent_id,
    }),
    columnHelper.accessor("os_family", {
      id: "os",
      header: COLUMN_LABELS.os,
      cell: (c) => c.getValue() || "no data",
    }),
    columnHelper.accessor((r) => r.metrics?.cpu_percent, {
      id: "cpu",
      header: COLUMN_LABELS.cpu,
      cell: (c) => (c.getValue() == null ? "no data" : `${c.getValue()}%`),
    }),
    columnHelper.accessor((r) => r.metrics, {
      id: "mem",
      header: COLUMN_LABELS.mem,
      cell: (c) => memPct(c.getValue()),
    }),
    columnHelper.accessor((r) => r.metrics, {
      id: "disk",
      header: COLUMN_LABELS.disk,
      cell: (c) => diskSummary(c.getValue()),
    }),
    columnHelper.accessor("gpu", { id: "gpu", header: COLUMN_LABELS.gpu, cell: () => "no data" }),
    columnHelper.accessor("service_counts", {
      id: "services",
      header: COLUMN_LABELS.services,
      cell: (c) => {
        const v = c.getValue();
        return `live ${v.live} · dead ${v.dead}`;
      },
    }),
    columnHelper.display({
      id: "alerts",
      header: COLUMN_LABELS.alerts,
      cell: () => "no data",
    }),
    columnHelper.accessor("last_seen_at", {
      id: "lastSeen",
      header: COLUMN_LABELS.lastSeen,
      cell: (c) => c.getValue() || "—",
    }),
    columnHelper.accessor("agent_version", {
      id: "agentVer",
      header: COLUMN_LABELS.agentVer,
      cell: (c) => c.getValue() || "no data",
    }),
  ];
}

type HostsPageProps = {
  view: HostsView;
  onViewSaved: () => void;
};

export function HostsPage({ view, onViewSaved }: HostsPageProps) {
  const [hosts, setHosts] = useState<HostListItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sorting, setSorting] = useState<SortingState>(() =>
    Array.isArray(view.sorting) ? view.sorting.map((s) => ({ id: s.id, desc: Boolean(s.desc) })) : [],
  );
  const [expanded, setExpanded] = useState<ExpandedState>({});
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>(() =>
    visibilityFromColumnIds(view.columns),
  );
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [showSaveAs, setShowSaveAs] = useState(false);
  const [showColumns, setShowColumns] = useState(false);
  const [saveTitle, setSaveTitle] = useState("");

  useEffect(() => {
    setSorting(Array.isArray(view.sorting) ? view.sorting.map((s) => ({ id: s.id, desc: Boolean(s.desc) })) : []);
    setColumnVisibility(visibilityFromColumnIds(view.columns));
    setSearch("");
    setStatusFilter("all");
  }, [view.id, view.columns, view.sorting]);

  const load = useCallback(async () => {
    try {
      const data = await fetchHosts();
      setHosts(data.hosts);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, POLL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const filteredHosts = useMemo(
    () => applyHostFilters(hosts, view.filters, search, statusFilter),
    [hosts, view.filters, search, statusFilter],
  );

  const columns = useMemo(
    () => [
      columnHelper.display({
        id: "expander",
        header: () => null,
        cell: ({ row }) => (
          <button type="button" className="text-white/60" onClick={() => row.toggleExpanded()}>
            {row.getIsExpanded() ? "▼" : "▶"}
          </button>
        ),
      }),
      ...buildDataColumns(),
    ],
    [],
  );

  const table = useReactTable({
    data: filteredHosts,
    columns,
    state: { sorting, expanded, columnVisibility },
    onSortingChange: setSorting,
    onExpandedChange: setExpanded,
    onColumnVisibilityChange: setColumnVisibility,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    getRowCanExpand: () => true,
  });

  async function handleSaveAs() {
    const title = saveTitle.trim();
    if (!title) return;
    await saveHostsView({
      title,
      filters: {
        ...view.filters,
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(statusFilter !== "all" ? { status: statusFilter } : {}),
      },
      columns: visibleColumnIds(columnVisibility),
      sorting: sorting.map((s) => ({ id: s.id, desc: s.desc })),
    });
    setShowSaveAs(false);
    setSaveTitle("");
    onViewSaved();
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">{view.title}</h1>
          <p className="text-sm text-white/50">
            {filteredHosts.length} hosts · refresh {POLL_MS / 1000}s
            {view.readOnly ? " · preset" : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="px-3 py-1.5 text-sm rounded bg-white/10" onClick={() => setShowColumns(true)}>
            Columns
          </button>
          <button type="button" className="px-3 py-1.5 text-sm rounded bg-white/10" onClick={() => setShowSaveAs(true)}>
            Save as…
          </button>
          <button type="button" className="px-3 py-1.5 text-sm rounded bg-sky-600/80" disabled title="Phase 1 next">
            Deploy Package
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <input
          className="px-3 py-1.5 rounded bg-black/30 border border-white/10 min-w-[200px]"
          placeholder="Search hosts…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="px-3 py-1.5 rounded bg-black/30 border border-white/10"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="all">All statuses</option>
          <option value="live">Live</option>
          <option value="dead">Dead</option>
        </select>
      </div>

      {error && <div className="text-sm text-red-400">{error}</div>}

      <div className="overflow-x-auto border border-white/10 rounded-lg">
        <table className="min-w-full text-sm">
          <thead className="bg-white/5 text-left text-white/60">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((header) => (
                  <th
                    key={header.id}
                    className="px-3 py-2 font-medium cursor-pointer select-none"
                    onClick={header.column.getToggleSortingHandler()}
                  >
                    {header.isPlaceholder ? null : (
                      <span className="inline-flex items-center gap-1">
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        {{ asc: " ↑", desc: " ↓" }[header.column.getIsSorted() as string] ?? null}
                      </span>
                    )}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.length === 0 && (
              <tr>
                <td colSpan={columns.length} className="px-3 py-8 text-center text-white/40">
                  No hosts match this view
                </td>
              </tr>
            )}
            {table.getRowModel().rows.map((row) => (
              <Fragment key={row.id}>
                <tr className="border-t border-white/10 hover:bg-white/5">
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className="px-3 py-2">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
                {row.getIsExpanded() && (
                  <tr key={`${row.id}-expanded`}>
                    <td colSpan={row.getVisibleCells().length} className="p-0">
                      <ExpandedHostPanel
                        agentId={row.original.agent_id}
                        defaultTab={view.expandedRow?.defaultTab === "jobs" ? "jobs" : "services"}
                      />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {showColumns && (
        <Modal title="Columns" onClose={() => setShowColumns(false)}>
          <div className="space-y-2 max-h-64 overflow-auto">
            {HOSTS_COLUMN_IDS.map((id) => (
              <label key={id} className="flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={columnVisibility[id] !== false}
                  onChange={(e) =>
                    setColumnVisibility((prev) => ({
                      ...prev,
                      [id]: e.target.checked,
                    }))
                  }
                />
                {COLUMN_LABELS[id]}
              </label>
            ))}
          </div>
          <div className="flex justify-end mt-3">
            <button type="button" className="px-3 py-1.5 text-sm rounded bg-sky-600" onClick={() => setShowColumns(false)}>
              Done
            </button>
          </div>
        </Modal>
      )}

      {showSaveAs && (
        <Modal title="Save view as" onClose={() => setShowSaveAs(false)}>
          <input
            className="w-full px-3 py-2 rounded bg-black/30 border border-white/10"
            placeholder="View name"
            value={saveTitle}
            onChange={(e) => setSaveTitle(e.target.value)}
          />
          <div className="flex justify-end gap-2 mt-3">
            <button type="button" className="px-3 py-1.5 text-sm" onClick={() => setShowSaveAs(false)}>
              Cancel
            </button>
            <button type="button" className="px-3 py-1.5 text-sm rounded bg-sky-600" onClick={handleSaveAs}>
              Save
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50" onClick={onClose}>
      <div
        className="bg-[#111827] border border-white/10 rounded-lg p-4 w-full max-w-md space-y-3"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="font-medium">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function ExpandedHostPanel({
  agentId,
  defaultTab,
}: {
  agentId: string;
  defaultTab: "services" | "jobs";
}) {
  const [tab, setTab] = useState<"services" | "jobs">(defaultTab);
  const [services, setServices] = useState<HostServiceRow[] | null>(null);
  const [jobs, setJobs] = useState<JobSnapshot[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [svc, jobResp] = await Promise.all([fetchHostServices(agentId), fetchHostJobs(agentId)]);
        if (!cancelled) {
          setServices(svc.services);
          setJobs(jobResp.jobs);
          setError(null);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [agentId]);

  return (
    <div className="bg-[#080c16] border-t border-white/10 p-4">
      <div className="flex gap-2 mb-3 text-xs">
        <button
          type="button"
          className={`px-2 py-1 rounded ${tab === "services" ? "bg-sky-600/30 text-sky-200" : "text-white/60"}`}
          onClick={() => setTab("services")}
        >
          Services
        </button>
        <button
          type="button"
          className={`px-2 py-1 rounded ${tab === "jobs" ? "bg-sky-600/30 text-sky-200" : "text-white/60"}`}
          onClick={() => setTab("jobs")}
        >
          Jobs
        </button>
      </div>
      {error && <div className="text-sm text-red-400 mb-2">{error}</div>}
      {tab === "services" && (
        <div className="space-y-2">
          {(services || []).map((s) => {
            const ver = resolveServiceVersion(s);
            return (
              <div
                key={`${s.service_type}:${s.instance_key}`}
                className="text-xs font-mono text-white/80 flex flex-wrap items-center gap-2"
              >
                <span>
                  {s.service_type}
                  {ver ? ` · v${ver}` : ""} · {s.instance_key} · {s.status} · pid {s.pid ?? "—"} · cpu{" "}
                  {s.process_metrics?.cpu_percent ?? "no data"} · mem {formatBytes(s.process_metrics?.memory_bytes)}
                </span>
                <a
                  href={buildPortalLogsUrl(agentId, s.service_type, s.instance_key)}
                  className="text-sky-400 hover:text-sky-300 no-underline"
                >
                  Logs
                </a>
              </div>
            );
          })}
          {services && services.length === 0 && <div className="text-white/40 text-sm">No services</div>}
          {!services && <div className="text-white/40 text-sm">Loading…</div>}
        </div>
      )}
      {tab === "jobs" && (
        <div className="space-y-2">
          {(jobs || []).map((j) => (
            <div key={j.job_id} className="text-xs font-mono text-white/80 flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex px-1.5 py-0.5 rounded text-[10px] uppercase border ${jobStatusClass(j.status)}`}
              >
                {j.status}
              </span>
              <span className="text-white">{jobTitle(j)}</span>
              <span className="text-white/40">{j.job_id}</span>
              <span className="text-white/40">{formatJobWhen(j.updated_at || j.created_at)}</span>
            </div>
          ))}
          {jobs && jobs.length === 0 && <div className="text-white/40 text-sm">No jobs for this host</div>}
          {!jobs && <div className="text-white/40 text-sm">Loading…</div>}
        </div>
      )}
    </div>
  );
}
