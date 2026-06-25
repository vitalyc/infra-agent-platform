import { useEffect, useMemo, useState } from "react";
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type SortingState,
} from "@tanstack/react-table";
import { fetchServices, type ServiceLink, type ServiceListItem } from "../api/client";
import { buildPortalLogsUrl } from "../lib/logsUrl";
import { resolveServiceVersion } from "../lib/serviceVersion";

const POLL_MS = 15000;
const columnHelper = createColumnHelper<ServiceListItem>();

function productLabel(row: ServiceListItem) {
  const fromTags = row.tags?.product != null ? String(row.tags.product) : "";
  const fromGroup = row.group?.product != null ? String(row.group.product) : "";
  return fromTags || fromGroup || "—";
}

function roleLabel(row: ServiceListItem) {
  return row.tags?.role != null ? String(row.tags.role) : null;
}

function memMb(row: ServiceListItem) {
  const bytes = row.process_metrics?.memory_bytes;
  if (bytes == null || !Number.isFinite(bytes)) return null;
  return Math.round(bytes / (1024 * 1024));
}

function formatUptime(row: ServiceListItem) {
  const sec = row.process_metrics?.uptime_seconds;
  if (sec != null && Number.isFinite(sec) && sec > 0) {
    if (sec < 3600) return `${Math.round(sec / 60)}m`;
    if (sec < 86400) return `${Math.round(sec / 3600)}h`;
    return `${Math.round(sec / 86400)}d`;
  }
  if (row.last_started_at) {
    const started = Date.parse(row.last_started_at);
    if (Number.isFinite(started)) {
      const sec2 = Math.max(0, Math.round((Date.now() - started) / 1000));
      if (sec2 < 3600) return `${Math.round(sec2 / 60)}m`;
      if (sec2 < 86400) return `${Math.round(sec2 / 3600)}h`;
      return `${Math.round(sec2 / 86400)}d`;
    }
  }
  return "—";
}

function formatAgo(iso: string | null) {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  const sec = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.round(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.round(sec / 3600)}h ago`;
  return `${Math.round(sec / 86400)}d ago`;
}

function StatusBadge({ status }: { status: string }) {
  const s = status.toLowerCase();
  const styles =
    s === "live"
      ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
      : s === "missing"
        ? "bg-amber-500/15 text-amber-400 border-amber-500/30"
        : s === "dead"
          ? "bg-red-500/15 text-red-400 border-red-500/30"
          : "bg-white/5 text-white/50 border-white/10";
  return (
    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono uppercase border ${styles}`}>
      <span className="w-1.5 h-1.5 rounded-full bg-current opacity-80" />
      {status}
    </span>
  );
}

function EnvChip({ env }: { env: string }) {
  const e = env.toLowerCase();
  const color =
    e === "prod" || e === "production"
      ? "text-sky-400 border-sky-500/30 bg-sky-500/10"
      : e === "staging"
        ? "text-amber-400 border-amber-500/30 bg-amber-500/10"
        : "text-white/60 border-white/10 bg-white/5";
  return (
    <span className={`inline-block px-1.5 py-0.5 text-[10px] font-mono rounded border ${color}`}>{env}</span>
  );
}

function CpuBar({ value }: { value: number | null | undefined }) {
  if (value == null || !Number.isFinite(value)) {
    return <span className="text-white/30 text-xs font-mono">—</span>;
  }
  const pct = Math.min(100, Math.max(0, value));
  const color = pct >= 90 ? "bg-red-500" : pct >= 70 ? "bg-amber-500" : "bg-sky-500";
  return (
    <div className="flex items-center gap-2 min-w-[72px]">
      <div className="flex-1 h-1.5 rounded-full bg-white/10 overflow-hidden">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="text-[10px] font-mono text-white/50 w-8 text-right">{Math.round(pct)}%</span>
    </div>
  );
}

function ServiceLinks({ links }: { links: ServiceLink[] }) {
  if (!links.length) return <span className="text-white/30 text-xs">—</span>;
  return (
    <div className="flex flex-wrap gap-1 max-w-[140px]">
      {links.slice(0, 3).map((link, i) => (
        <a
          key={`${link.url}-${i}`}
          href={link.url}
          target="_blank"
          rel="noreferrer"
          title={link.label || link.url}
          className="text-[10px] font-mono text-sky-400 hover:text-sky-300 underline truncate max-w-[120px]"
        >
          {link.label || "link"}
        </a>
      ))}
      {links.length > 3 && <span className="text-[10px] text-white/40">+{links.length - 3}</span>}
    </div>
  );
}

export function ServicesPage() {
  const [rows, setRows] = useState<ServiceListItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filterStatus, setFilterStatus] = useState("all");
  const [sorting, setSorting] = useState<SortingState>([{ id: "service", desc: false }]);

  const load = () =>
    fetchServices()
      .then((d) => {
        setRows(d.services);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));

  useEffect(() => {
    load();
    const timer = window.setInterval(load, POLL_MS);
    return () => window.clearInterval(timer);
  }, []);

  const summary = useMemo(
    () => ({
      total: rows.length,
      live: rows.filter((r) => r.status === "live").length,
      missing: rows.filter((r) => r.status === "missing").length,
      dead: rows.filter((r) => r.status === "dead").length,
    }),
    [rows],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (filterStatus !== "all" && r.status !== filterStatus) return false;
      if (!q) return true;
      const hay = [
        r.host,
        r.display_hostname,
        r.service,
        r.instance_key,
        resolveServiceVersion(r),
        productLabel(r),
        roleLabel(r),
        r.environment,
        r.tags?.client,
        r.group?.client,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [rows, search, filterStatus]);

  const columns = useMemo(
    () => [
      columnHelper.accessor("status", {
        header: "Status",
        cell: (c) => <StatusBadge status={String(c.getValue())} />,
      }),
      columnHelper.display({
        id: "service",
        header: "Service",
        cell: ({ row }) => {
          const ver = resolveServiceVersion(row.original);
          return (
            <div className="font-mono leading-tight min-w-[140px]">
              <div className="text-xs font-semibold text-white">{row.original.service}</div>
              <div className="text-[10px] text-white/40 max-w-[200px] truncate" title={row.original.instance_key}>
                {row.original.instance_key}
              </div>
              {ver && <div className="text-[10px] text-sky-400/90 font-mono mt-0.5">v{ver}</div>}
            </div>
          );
        },
      }),
      columnHelper.display({
        id: "host",
        header: "Host",
        cell: ({ row }) => (
          <div className="font-mono leading-tight min-w-[120px]">
            <div className="text-xs text-white">{row.original.display_hostname || row.original.host}</div>
            <div className="text-[10px] text-cyan-500/80 truncate max-w-[160px]" title={row.original.host}>
              {row.original.host}
            </div>
          </div>
        ),
      }),
      columnHelper.accessor("pid", {
        header: "PID",
        cell: (c) => <span className="font-mono text-xs text-white/60">{c.getValue() ?? "—"}</span>,
      }),
      columnHelper.accessor((r) => resolveServiceVersion(r), {
        id: "app_version",
        header: "Version",
        cell: (c) => <span className="font-mono text-xs text-white/60">{c.getValue() || "—"}</span>,
      }),
      columnHelper.accessor("environment", {
        header: "Env",
        cell: (c) => {
          const v = c.getValue();
          return v ? <EnvChip env={v} /> : <span className="text-white/30 text-xs">—</span>;
        },
      }),
      columnHelper.accessor((r) => productLabel(r), {
        id: "product",
        header: "Product",
        cell: (c) => <span className="text-xs text-white/60">{c.getValue()}</span>,
      }),
      columnHelper.accessor((r) => roleLabel(r), {
        id: "role",
        header: "Role",
        cell: (c) => {
          const v = c.getValue();
          return v ? (
            <span className="inline-block px-1.5 py-0.5 text-[10px] font-mono bg-white/5 border border-white/10 rounded text-white/60">
              {v}
            </span>
          ) : (
            <span className="text-white/30 text-xs">—</span>
          );
        },
      }),
      columnHelper.display({
        id: "uptime",
        header: "Uptime",
        cell: ({ row }) => {
          const isDead = row.original.status === "dead";
          if (isDead) {
            return (
              <span className="font-mono text-xs text-red-400" title="Last heartbeat">
                {formatAgo(row.original.heartbeat)}
              </span>
            );
          }
          return <span className="font-mono text-xs text-white/60">{formatUptime(row.original)}</span>;
        },
      }),
      columnHelper.display({
        id: "cpu",
        header: "CPU",
        cell: ({ row }) =>
          row.original.status === "dead" ? (
            <span className="text-white/30 text-xs font-mono">—</span>
          ) : (
            <CpuBar value={row.original.process_metrics?.cpu_percent} />
          ),
      }),
      columnHelper.display({
        id: "mem",
        header: "Mem (MB)",
        cell: ({ row }) => {
          const mb = memMb(row.original);
          const dead = row.original.status === "dead";
          return (
            <span className={`font-mono text-xs ${dead ? "text-white/30" : "text-white/60"}`}>
              {mb != null ? mb.toLocaleString() : "—"}
            </span>
          );
        },
      }),
      columnHelper.display({
        id: "logs",
        header: "Logs",
        cell: ({ row }) => (
          <a
            href={buildPortalLogsUrl(row.original.host, row.original.service, row.original.instance_key)}
            className="text-xs text-sky-400 hover:text-sky-300 no-underline"
          >
            View
          </a>
        ),
      }),
      columnHelper.accessor("links", {
        header: "Links",
        cell: (c) => <ServiceLinks links={c.getValue() || []} />,
      }),
      columnHelper.display({
        id: "install",
        header: "Install",
        cell: ({ row }) => (
          <span
            className="font-mono text-[10px] text-white/40 max-w-[120px] truncate block"
            title={row.original.install_root || undefined}
          >
            {row.original.install_root || "—"}
          </span>
        ),
      }),
    ],
    [],
  );

  const table = useReactTable({
    data: filtered,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Services</h1>
        <p className="text-sm text-white/50">Flat inventory of every service instance · refresh {POLL_MS / 1000}s</p>
      </div>

      <div className="flex gap-3 flex-wrap">
        {[
          { label: "Total", value: summary.total, color: "text-white" },
          { label: "Live", value: summary.live, color: "text-emerald-400" },
          { label: "Missing", value: summary.missing, color: "text-amber-400" },
          { label: "Dead", value: summary.dead, color: "text-red-400" },
        ].map(({ label, value, color }) => (
          <div key={label} className="flex items-center gap-1.5 bg-white/5 border border-white/10 rounded-md px-3 py-1.5">
            <span className="text-xs text-white/50">{label}</span>
            <span className={`text-sm font-semibold font-mono ${color}`}>{value}</span>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          className="px-3 py-1.5 text-sm rounded bg-black/30 border border-white/10 min-w-[220px]"
          placeholder="Search services…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="px-3 py-1.5 text-sm rounded bg-black/30 border border-white/10"
          value={filterStatus}
          onChange={(e) => setFilterStatus(e.target.value)}
        >
          <option value="all">All statuses</option>
          <option value="live">Live</option>
          <option value="missing">Missing</option>
          <option value="dead">Dead</option>
        </select>
        <span className="text-xs text-white/50 ml-auto">{filtered.length} instances</span>
      </div>

      {error && <div className="text-red-400 text-sm">{error}</div>}

      <div className="overflow-x-auto border border-white/10 rounded-lg">
        <table className="min-w-full text-sm">
          <thead className="bg-white/5 text-left text-white/60">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((header) => (
                  <th
                    key={header.id}
                    className="px-3 py-2 font-medium whitespace-nowrap cursor-pointer select-none"
                    onClick={header.column.getToggleSortingHandler()}
                  >
                    {flexRender(header.column.columnDef.header, header.getContext())}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.map((row) => (
              <tr key={row.id} className="border-t border-white/10 hover:bg-white/5">
                {row.getVisibleCells().map((cell) => (
                  <td key={cell.id} className="px-3 py-2 align-top">
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            ))}
            {table.getRowModel().rows.length === 0 && (
              <tr>
                <td colSpan={columns.length} className="px-3 py-8 text-center text-white/40">
                  No services match filters
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
