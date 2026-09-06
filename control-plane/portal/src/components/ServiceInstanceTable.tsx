import { useEffect, useMemo, useState } from "react";
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type OnChangeFn,
  type SortingState,
  type VisibilityState,
} from "@tanstack/react-table";
import type { ServiceListItem } from "../api/client";
import { EnvChip } from "./EnvChip";
import { ServiceLinks } from "./ServiceLinks";
import { ServiceActionMenu } from "./ServiceActionMenu";
import { ServiceConfigModal } from "./ServiceConfigModal";
import { DataTableShell, StatusBadge } from "./ui/portalUi";
import { buildPortalLogsHref } from "../lib/logsUrl";
import { normalizeEnvForFilter } from "../lib/inventoryLabels";
import { serviceGroupClient } from "../lib/serviceGroup";
import { compactJson, logTargetsSummary, pathList, tagPairs } from "../lib/tableFormat";
import { formatRelativeTime } from "../lib/hostUi";
import { cn } from "../lib/statusUi";
import { serviceProductLabel } from "../lib/serviceProduct";
import { resolveServiceVersion } from "../lib/serviceVersion";
import { HOST_PANEL_SERVICE_COLUMNS, visibilityFromColumnIds } from "../lib/serviceView";
import {
  discoverySourceBadgeClass,
  discoverySourceLabel,
  discoverySourceTitle,
  resolveDiscoverySource,
} from "../lib/serviceDiscovery";

const columnHelper = createColumnHelper<ServiceListItem>();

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

function CpuBar({ value }: { value: number | null | undefined }) {
  if (value == null || !Number.isFinite(value)) {
    return <span className="text-muted-foreground/40 text-xs font-mono">—</span>;
  }
  const pct = Math.min(100, Math.max(0, value));
  const color = pct >= 90 ? "bg-red-500" : pct >= 70 ? "bg-amber-500" : "bg-sky-500";
  return (
    <div className="flex items-center gap-2 min-w-[72px]">
      <div className="flex-1 h-1.5 rounded-full bg-white/10 overflow-hidden">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="text-[10px] font-mono text-muted-foreground w-8 text-right">{Math.round(pct)}%</span>
    </div>
  );
}

function counterNum(row: ServiceListItem, key: string): number | undefined {
  const raw = row.counters?.[key];
  if (raw == null || raw === "") return undefined;
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function formatMs(n: number): string {
  if (n >= 100) return `${Math.round(n)}ms`;
  if (n >= 10) return `${n.toFixed(1)}ms`;
  return `${n.toFixed(2)}ms`;
}

function MetricDash() {
  return <span className="text-muted-foreground/40 text-xs font-mono">—</span>;
}

function MetricMs({ row, value, warnAt, alertAt }: { row: ServiceListItem; value: number | undefined; warnAt: number; alertAt: number }) {
  if (row.status === "dead" || value == null) return <MetricDash />;
  const color = value >= alertAt ? "text-red-400" : value >= warnAt ? "text-amber-400" : "text-muted-foreground";
  return <span className={cn("font-mono text-xs", color)}>{formatMs(value)}</span>;
}

function buildColumns(
  hideHost: boolean,
  onServiceChanged: (() => void) | undefined,
  onViewConfig: (row: ServiceListItem) => void,
): ColumnDef<ServiceListItem, unknown>[] {
  const cols: ColumnDef<ServiceListItem, unknown>[] = [
    columnHelper.accessor("status", {
      header: "Status",
      cell: (c) => <StatusBadge status={String(c.getValue())} raw />,
    }),
    columnHelper.display({
      id: "service",
      header: "Service",
      cell: ({ row }) => {
        const ver = resolveServiceVersion(row.original);
        return (
          <div className="font-mono leading-tight min-w-[140px]">
            <div className="text-xs font-semibold text-foreground">{row.original.service}</div>
            <div className="text-[10px] text-muted-foreground/50 max-w-[200px] truncate" title={row.original.instance_key}>
              {row.original.instance_key}
            </div>
            {ver && <div className="text-[10px] text-sky-400/90 font-mono mt-0.5">v{ver}</div>}
          </div>
        );
      },
    }),
  ];

  if (!hideHost) {
    cols.push(
      columnHelper.display({
        id: "host",
        header: "Host",
        cell: ({ row }) => (
          <div className="font-mono leading-tight min-w-[120px]">
            <div className="text-xs text-foreground">{row.original.display_hostname || row.original.host}</div>
            <div className="text-[10px] text-cyan-500/80 truncate max-w-[160px]" title={row.original.host}>
              {row.original.host}
            </div>
          </div>
        ),
      }),
    );
  }

  cols.push(
    columnHelper.display({
      id: "source",
      header: "Source",
      cell: ({ row }) => {
        const source = resolveDiscoverySource(row.original);
        const label = discoverySourceLabel(source);
        if (label === "—") {
          return <span className="text-muted-foreground/30 text-xs">—</span>;
        }
        return (
          <span
            className={`inline-block px-1.5 py-0.5 text-[10px] font-mono rounded border ${discoverySourceBadgeClass(source)}`}
            title={discoverySourceTitle(row.original)}
          >
            {label}
          </span>
        );
      },
    }),
    columnHelper.accessor("pid", {
      header: "PID",
      cell: (c) => {
        const pid = c.getValue();
        const shared = Boolean(c.row.original.shared_pid);
        if (pid == null) return <span className="font-mono text-xs text-muted-foreground">—</span>;
        return (
          <span className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground" title={shared ? "Same PID on another service row" : undefined}>
            {pid}
            {shared ? (
              <span className="text-[9px] uppercase tracking-wide text-amber-400/90 border border-amber-500/30 rounded px-1 py-px">
                shared
              </span>
            ) : null}
          </span>
        );
      },
    }),
    columnHelper.accessor((r) => resolveServiceVersion(r), {
      id: "app_version",
      header: "Version",
      cell: (c) => <span className="font-mono text-xs text-muted-foreground">{c.getValue() || "—"}</span>,
    }),
    columnHelper.accessor("environment", {
      header: "Env",
      cell: (c) => <EnvChip env={normalizeEnvForFilter(c.getValue())} />,
    }),
    columnHelper.accessor((r) => serviceProductLabel(r), {
      id: "product",
      header: "Product",
      cell: (c) => {
        const label = c.getValue();
        return label === "—" ? (
          <EnvChip env="unassigned" />
        ) : (
          <span className="text-xs text-muted-foreground">{label}</span>
        );
      },
    }),
    columnHelper.accessor((r) => roleLabel(r), {
      id: "role",
      header: "Role",
      cell: (c) => {
        const v = c.getValue();
        return v ? (
          <span className="inline-block px-1.5 py-0.5 text-[10px] font-mono bg-muted/40 border border-border rounded text-muted-foreground">
            {v}
          </span>
        ) : (
          <span className="text-muted-foreground/30 text-xs">—</span>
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
        return <span className="font-mono text-xs text-muted-foreground">{formatUptime(row.original)}</span>;
      },
    }),
    columnHelper.display({
      id: "cpu",
      header: "CPU",
      cell: ({ row }) =>
        row.original.status === "dead" ? (
          <span className="text-muted-foreground/30 text-xs font-mono">—</span>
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
          <span className={`font-mono text-xs ${dead ? "text-muted-foreground/30" : "text-muted-foreground"}`}>
            {mb != null ? mb.toLocaleString() : "—"}
          </span>
        );
      },
    }),
    columnHelper.accessor((r) => counterNum(r, "pm2_http_rpm"), {
      id: "httpRpm",
      header: "HTTP rpm",
      sortUndefined: "last",
      cell: ({ row, getValue }) => {
        const value = getValue();
        if (row.original.status === "dead" || value == null) return <MetricDash />;
        return <span className="font-mono text-xs text-muted-foreground">{value}</span>;
      },
    }),
    columnHelper.accessor((r) => counterNum(r, "pm2_http_p95_ms"), {
      id: "httpP95",
      header: "HTTP p95",
      sortUndefined: "last",
      cell: ({ row, getValue }) => <MetricMs row={row.original} value={getValue()} warnAt={200} alertAt={1000} />,
    }),
    columnHelper.accessor((r) => counterNum(r, "pm2_heap_usage_pct"), {
      id: "heapPct",
      header: "Heap %",
      sortUndefined: "last",
      cell: ({ row, getValue }) =>
        row.original.status === "dead" ? <MetricDash /> : <CpuBar value={getValue() ?? null} />,
    }),
    columnHelper.accessor((r) => counterNum(r, "pm2_heap_used_mb"), {
      id: "heapMb",
      header: "Heap MB",
      sortUndefined: "last",
      cell: ({ row, getValue }) => {
        const value = getValue();
        if (row.original.status === "dead" || value == null) return <MetricDash />;
        return <span className="font-mono text-xs text-muted-foreground">{value}</span>;
      },
    }),
    columnHelper.accessor((r) => counterNum(r, "pm2_loop_p95_ms"), {
      id: "loopP95",
      header: "Loop p95",
      sortUndefined: "last",
      cell: ({ row, getValue }) => <MetricMs row={row.original} value={getValue()} warnAt={50} alertAt={100} />,
    }),
    columnHelper.display({
      id: "logs",
      header: "Logs",
      cell: ({ row }) => (
        <a
          href={buildPortalLogsHref(row.original.host, row.original.service, row.original.instance_key)}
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
          className="font-mono text-[10px] text-muted-foreground/50 max-w-[120px] truncate block"
          title={row.original.install_root || undefined}
        >
          {row.original.install_root || "—"}
        </span>
      ),
    }),
    columnHelper.accessor("instance_key", {
      id: "instanceKey",
      header: "Instance Key",
      cell: (c) => (
        <span className="font-mono text-[10px] text-muted-foreground truncate max-w-[180px] block" title={c.getValue()}>
          {c.getValue() || "—"}
        </span>
      ),
    }),
    columnHelper.display({
      id: "client",
      header: "Client",
      cell: ({ row }) => {
        const client = serviceGroupClient(row.original);
        return client ? (
          <span className="text-xs text-muted-foreground">{client}</span>
        ) : (
          <span className="text-muted-foreground/30 text-xs">—</span>
        );
      },
    }),
    columnHelper.accessor("display_hostname", {
      id: "displayHostname",
      header: "Display Hostname",
      cell: (c) => <span className="font-mono text-xs text-muted-foreground">{c.getValue() || "—"}</span>,
    }),
    columnHelper.display({
      id: "hostEnvironment",
      header: "Host Environment",
      cell: ({ row }) => {
        const env = row.original.host_tags?.environment;
        if (env == null) return <span className="text-muted-foreground/30 text-xs">—</span>;
        return <EnvChip env={normalizeEnvForFilter(String(env))} />;
      },
    }),
    columnHelper.display({
      id: "hostProduct",
      header: "Host Product",
      cell: ({ row }) => {
        const product = row.original.host_tags?.product;
        return product != null ? (
          <span className="text-xs text-muted-foreground">{String(product)}</span>
        ) : (
          <span className="text-muted-foreground/30 text-xs">—</span>
        );
      },
    }),
    columnHelper.accessor("heartbeat", {
      id: "heartbeat",
      header: "Heartbeat",
      cell: (c) => (
        <span className="font-mono text-xs text-muted-foreground">{formatRelativeTime(c.getValue())}</span>
      ),
    }),
    columnHelper.accessor("missing_since_at", {
      id: "missingSince",
      header: "Missing Since",
      cell: (c) => (
        <span className="font-mono text-xs text-amber-400">{formatRelativeTime(c.getValue())}</span>
      ),
    }),
    columnHelper.accessor("last_started_at", {
      id: "lastStarted",
      header: "Last Started",
      cell: (c) => (
        <span className="font-mono text-xs text-muted-foreground">{formatRelativeTime(c.getValue())}</span>
      ),
    }),
    columnHelper.display({
      id: "configRoots",
      header: "Config Roots",
      cell: ({ row }) => (
        <span
          className="font-mono text-[10px] text-muted-foreground truncate max-w-[160px] block"
          title={row.original.config_roots?.join(", ")}
        >
          {pathList(row.original.config_roots)}
        </span>
      ),
    }),
    columnHelper.display({
      id: "configFiles",
      header: "Config Files",
      cell: ({ row }) => (
        <span
          className="font-mono text-[10px] text-muted-foreground truncate max-w-[160px] block"
          title={row.original.config_files?.join(", ")}
        >
          {pathList(row.original.config_files)}
        </span>
      ),
    }),
    columnHelper.display({
      id: "logTargets",
      header: "Log Targets",
      cell: ({ row }) => (
        <span
          className="font-mono text-[10px] text-muted-foreground truncate max-w-[160px] block"
          title={compactJson(row.original.log_targets, 200)}
        >
          {logTargetsSummary(row.original.log_targets)}
        </span>
      ),
    }),
    columnHelper.display({
      id: "health",
      header: "Health",
      cell: ({ row }) => (
        <span
          className="font-mono text-[10px] text-muted-foreground truncate max-w-[140px] block"
          title={compactJson(row.original.health, 200)}
        >
          {compactJson(row.original.health)}
        </span>
      ),
    }),
    columnHelper.display({
      id: "counters",
      header: "Counters",
      cell: ({ row }) => (
        <span
          className="font-mono text-[10px] text-muted-foreground truncate max-w-[140px] block"
          title={compactJson(row.original.counters, 200)}
        >
          {compactJson(row.original.counters)}
        </span>
      ),
    }),
    columnHelper.display({
      id: "safeConfig",
      header: "Safe Config",
      cell: ({ row }) => (
        <span
          className="font-mono text-[10px] text-muted-foreground truncate max-w-[140px] block"
          title={compactJson(row.original.safe_config, 200)}
        >
          {compactJson(row.original.safe_config)}
        </span>
      ),
    }),
    columnHelper.display({
      id: "serviceTags",
      header: "Service Tags",
      cell: ({ row }) => (
        <span
          className="font-mono text-[10px] text-muted-foreground truncate max-w-[180px] block"
          title={tagPairs(row.original.tags)}
        >
          {tagPairs(row.original.tags)}
        </span>
      ),
    }),
    columnHelper.display({
      id: "tagName",
      header: "Name (tag)",
      cell: ({ row }) => {
        const name = row.original.tags?.name;
        return name != null ? (
          <span className="text-xs text-muted-foreground">{String(name)}</span>
        ) : (
          <span className="text-muted-foreground/30 text-xs">—</span>
        );
      },
    }),
    columnHelper.display({
      id: "actions",
      header: "",
      cell: ({ row }) => (
        <ServiceActionMenu
          row={row.original}
          onChanged={onServiceChanged}
          onViewConfig={() => onViewConfig(row.original)}
        />
      ),
    }),
  );

  return cols;
}

type ServiceInstanceTableProps = {
  rows: ServiceListItem[];
  hideHost?: boolean;
  showInstall?: boolean;
  sorting?: SortingState;
  onSortingChange?: OnChangeFn<SortingState>;
  columnVisibility?: VisibilityState;
  onColumnVisibilityChange?: OnChangeFn<VisibilityState>;
  emptyMessage?: string;
  embedded?: boolean;
  onServiceChanged?: () => void;
  onModalActiveChange?: (active: boolean) => void;
};

const DEFAULT_COLUMN_VISIBILITY: VisibilityState = { install: false };

export function ServiceInstanceTable({
  rows,
  hideHost = false,
  showInstall = false,
  sorting: controlledSorting,
  onSortingChange,
  columnVisibility: controlledColumnVisibility,
  onColumnVisibilityChange,
  emptyMessage = "No services match filters",
  embedded = false,
  onServiceChanged,
  onModalActiveChange,
}: ServiceInstanceTableProps) {
  const [internalColumnVisibility, setInternalColumnVisibility] = useState<VisibilityState>(() => {
    if (embedded) {
      return visibilityFromColumnIds([...HOST_PANEL_SERVICE_COLUMNS]);
    }
    return showInstall ? {} : DEFAULT_COLUMN_VISIBILITY;
  });
  const columnVisibility = controlledColumnVisibility ?? internalColumnVisibility;
  const setColumnVisibility = onColumnVisibilityChange ?? setInternalColumnVisibility;
  const [configRow, setConfigRow] = useState<ServiceListItem | null>(null);

  useEffect(() => {
    onModalActiveChange?.(configRow != null);
  }, [configRow, onModalActiveChange]);

  const columns = useMemo(
    () => buildColumns(hideHost, onServiceChanged, setConfigRow),
    [hideHost, onServiceChanged],
  );

  const table = useReactTable({
    data: rows,
    columns,
    state: {
      ...(controlledSorting ? { sorting: controlledSorting } : {}),
      columnVisibility,
    },
    onSortingChange,
    onColumnVisibilityChange: (updater) => {
      setColumnVisibility((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        return { ...next, actions: true };
      });
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const visibleColCount = table.getVisibleLeafColumns().length;

  const shell = (
    <table className="min-w-full text-sm border-collapse">
      <thead className={embedded ? "bg-muted/30 border-b border-border/50" : "bg-muted/40 text-left text-muted-foreground border-b border-border"}>
        {table.getHeaderGroups().map((hg) => (
          <tr key={hg.id}>
            {hg.headers
              .filter((header) => header.column.getIsVisible())
              .map((header) => (
              <th
                key={header.id}
                className={`px-3 text-left text-[10px] font-mono uppercase tracking-wider text-muted-foreground/50 whitespace-nowrap ${
                  embedded ? "py-1.5" : "py-2 font-medium"
                } ${header.column.getCanSort() ? "cursor-pointer select-none" : ""}`}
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
          <tr
            key={row.id}
            className={
              embedded
                ? "group border-b border-border/30 hover:bg-muted/20 last:border-0"
                : "group border-t border-border hover:bg-muted/20"
            }
          >
            {row.getVisibleCells().map((cell) => (
              <td
                key={cell.id}
                className={cn(
                  "px-3 py-2 align-top text-sm",
                  cell.column.id === "actions" && embedded && "opacity-0 group-hover:opacity-100 transition-opacity",
                  cell.column.id === "actions" && "w-8 pr-2",
                )}
              >
                {flexRender(cell.column.columnDef.cell, cell.getContext())}
              </td>
            ))}
          </tr>
        ))}
        {table.getRowModel().rows.length === 0 && (
          <tr>
            <td colSpan={visibleColCount} className="px-3 py-8 text-center text-muted-foreground/50 text-xs font-mono">
              {emptyMessage}
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );

  const modals = (
    <>
      {configRow && (
        <ServiceConfigModal
          row={configRow}
          onClose={() => setConfigRow(null)}
          onSaved={() => {
            onServiceChanged?.();
          }}
        />
      )}
    </>
  );

  if (embedded) {
    return (
      <>
        <div className="rounded-md border border-border/50 bg-background overflow-x-auto overflow-y-visible">{shell}</div>
        {modals}
      </>
    );
  }

  return (
    <>
      <DataTableShell className="overflow-x-auto">{shell}</DataTableShell>
      {modals}
    </>
  );
}
