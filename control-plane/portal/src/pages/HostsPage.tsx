import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import {

  createColumnHelper,

  flexRender,

  getCoreRowModel,

  getSortedRowModel,

  useReactTable,

  type ColumnDef,

  type SortingState,

  type VisibilityState,

} from "@tanstack/react-table";

import { Link, useNavigate } from "react-router-dom";

import { CalendarClock, CalendarOff, ChevronRight, Columns3, Moon } from "lucide-react";

import {

  createSleepNow,

  createSleepSchedule,

  deleteHostsView,

  fetchHosts,

  saveHostsView,

  updateHostsView,

  type HostListItem,

  type HostsView,

} from "../api/client";

import { ActionMenu, type ActionMenuItem } from "../components/ActionMenu";
import { EnvChip } from "../components/EnvChip";
import { ExpandedHostPanel } from "../components/ExpandedHostPanel";
import { InvalidateSelectedHostsButton } from "../components/InvalidateHostButton";
import { PackageJobModal } from "../components/PackageJobModal";

import {

  btnGhostClassName,

  btnPrimaryClassName,

  DataTableShell,

  inputClassName,

  PeakMetricBar,

  SearchInput,

  StatusBadge,

  SummaryChip,

  TableTd,

  TableTh,

} from "../components/ui/portalUi";

import { cpuPeakPercent, diskPercent, formatRelativeTime, hostHealth, memPercent, memPeakPercent } from "../lib/hostUi";
import { dayLabel, formatSleepUntil } from "../lib/sleepTime";

import { hostMatchesPortalEnvFilter, hostMatchesPortalHostTypeFilter, hostMatchesPortalProductFilter, usePortalFilters } from "../lib/portalFilters";
import { HOSTS_COLUMN_IDS, HOSTS_COLUMN_LABELS, visibleColumnIds, visibilityFromColumnIds } from "../lib/hostView";
import { usePageTitle } from "../lib/pageTitle";
import { tagPairs } from "../lib/tableFormat";
import { normalizeEnvForFilter } from "../lib/inventoryLabels";

import { cn } from "../lib/statusUi";



const POLL_MS = 15000;

const columnHelper = createColumnHelper<HostListItem>();

function applyHostFilters(
  hosts: HostListItem[],
  search: string,
  statusFilter: string,
  selectedEnvs: Set<string>,
  selectedProducts: Set<string>,
  selectedHostTypes: Set<string>,
) {
  const q = search.trim().toLowerCase();

  return hosts.filter((h) => {
    const health = hostHealth(h);
    if (statusFilter !== "all" && health !== statusFilter) return false;

    if (q) {
      const hay = `${h.display_hostname || ""} ${h.agent_id} ${h.internal_ip || ""} ${h.public_ip || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }

    if (!hostMatchesPortalProductFilter(h, selectedProducts)) return false;
    if (!hostMatchesPortalEnvFilter(h, selectedEnvs)) return false;
    if (!hostMatchesPortalHostTypeFilter(h, selectedHostTypes)) return false;

    return true;
  });
}



/** 0 none, 1 has a schedule and is awake, 2 sleeping now. */
function sleepColumnRank(host: HostListItem): number {
  if (host.agent_status === "sleeping" || host.sleep?.status === "sleeping") return 2;
  if (host.sleep) return 1;
  return 0;
}

function SleepScheduleIcon({ host }: { host: HostListItem }) {
  const rank = sleepColumnRank(host);
  const iconClass = "w-4 h-4 text-foreground/80";
  if (rank === 2) {
    return (
      <span title="Sleeping now" className="inline-flex">
        <Moon className={iconClass} aria-label="Sleeping now" />
      </span>
    );
  }
  if (rank === 1) {
    const title =
      host.sleep?.deferred_reason === "in_flight_job"
        ? "Scheduled, waiting for the current job"
        : "Scheduled, awake now";
    return (
      <span title={title} className="inline-flex">
        <CalendarClock className={iconClass} aria-label={title} />
      </span>
    );
  }
  return (
    <span title="No schedule" className="inline-flex">
      <CalendarOff className={iconClass} aria-label="No schedule" />
    </span>
  );
}

// Mixed accessor/display columns cannot share a precise TValue; ColumnDef is invariant in that parameter.
type HostsColumnDef = ColumnDef<HostListItem, any>;

function buildDataColumns(): HostsColumnDef[] {

  return [

    columnHelper.display({

      id: "status",

      header: HOSTS_COLUMN_LABELS.status,

      cell: ({ row }) => <StatusBadge status={hostHealth(row.original)} className="normal-case" />,

    }),

    columnHelper.display({

      id: "hostName",

      header: HOSTS_COLUMN_LABELS.hostName,

      cell: ({ row }) => {

        const h = row.original;

        return (

          <div className="font-mono leading-tight">

            <div className="text-[11px] font-medium text-foreground group-hover:text-primary transition-colors">{h.agent_id}</div>

            <div className="text-[10px] text-muted-foreground/50">{h.display_hostname || "—"}</div>

          </div>

        );

      },

    }),

    columnHelper.accessor("os_family", {

      id: "os",

      header: HOSTS_COLUMN_LABELS.os,

      cell: (c) => <span className="font-mono text-xs text-muted-foreground">{c.getValue() || "—"}</span>,

    }),

    columnHelper.display({

      id: "cpu",

      header: HOSTS_COLUMN_LABELS.cpu,

      cell: ({ row }) => (
        <PeakMetricBar
          current={row.original.metrics?.cpu_percent ?? null}
          peak={cpuPeakPercent(row.original.metrics)}
          peakAt={row.original.metrics?.cpu_peak_at ?? null}
        />
      ),

    }),

    columnHelper.display({

      id: "mem",

      header: HOSTS_COLUMN_LABELS.mem,

      cell: ({ row }) => (
        <PeakMetricBar
          current={memPercent(row.original.metrics)}
          peak={memPeakPercent(row.original.metrics)}
          peakAt={row.original.metrics?.memory_peak_at ?? null}
        />
      ),

    }),

    columnHelper.display({

      id: "disk",

      header: HOSTS_COLUMN_LABELS.disk,

      cell: ({ row }) => <PeakMetricBar current={diskPercent(row.original.metrics)} warn={80} crit={95} />,

    }),

    columnHelper.accessor((row) => sleepColumnRank(row), {
      id: "sleep",
      header: HOSTS_COLUMN_LABELS.sleep,
      cell: ({ row }) => <SleepScheduleIcon host={row.original} />,
      sortingFn: "basic",
    }),

    columnHelper.display({

      id: "gpu",

      header: HOSTS_COLUMN_LABELS.gpu,

      cell: () => <span className="text-xs font-mono text-muted-foreground/30">—</span>,

    }),

    columnHelper.display({

      id: "services",

      header: HOSTS_COLUMN_LABELS.services,

      cell: ({ row }) => {

        const sc = row.original.service_counts;

        const fail = sc.dead;

        const ok = sc.live;

        if (fail === 0) {

          return (

            <span className="inline-flex items-center gap-1 text-xs font-mono text-emerald-400">

              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block" />

              {ok} OK

            </span>

          );

        }

        return (

          <span className="text-xs font-mono whitespace-nowrap">

            <span className="text-foreground">{ok} work</span>

            <span className="text-muted-foreground/40 mx-1">|</span>

            <span className="text-red-400">{fail} fail</span>

          </span>

        );

      },

    }),

    columnHelper.display({

      id: "alerts",

      header: HOSTS_COLUMN_LABELS.alerts,

      cell: ({ row }) => {
        const ac = row.original.alert_counts;
        const n = ac ? (ac.open > 0 ? ac.open : ac.last_24h) : 0;
        if (!n) {
          return <span className="text-xs font-mono text-muted-foreground/30">—</span>;
        }
        return (
          <Link
            to={`/alerts?host=${encodeURIComponent(row.original.agent_id)}`}
            className={cn(
              "text-xs font-mono tabular-nums hover:underline",
              ac && ac.open > 0 ? "text-amber-400" : "text-muted-foreground",
            )}
            onClick={(e) => e.stopPropagation()}
            title={ac && ac.open > 0 ? `${ac.open} open` : `${ac?.last_24h ?? n} in 24h`}
          >
            {ac && ac.open > 0 ? `${ac.open} open` : String(n)}
          </Link>
        );
      },

    }),

    columnHelper.display({

      id: "lastSeen",

      header: HOSTS_COLUMN_LABELS.lastSeen,

      cell: ({ row }) => {

        const health = hostHealth(row.original);

        const rel = formatRelativeTime(row.original.last_seen_at);

        return (

          <span className={cn("font-mono text-xs", health === "offline" ? "text-red-400" : "text-muted-foreground")}>

            {rel}

          </span>

        );

      },

    }),

    columnHelper.accessor("agent_version", {

      id: "agentVer",

      header: HOSTS_COLUMN_LABELS.agentVer,

      cell: (c) => <span className="font-mono text-xs text-muted-foreground">{c.getValue() || "—"}</span>,

    }),

    columnHelper.accessor("public_ip", {
      id: "publicIp",
      header: HOSTS_COLUMN_LABELS.publicIp,
      cell: (c) => <span className="font-mono text-xs text-muted-foreground">{c.getValue() || "—"}</span>,
    }),

    columnHelper.accessor("internal_ip", {
      id: "internalIp",
      header: HOSTS_COLUMN_LABELS.internalIp,
      cell: (c) => <span className="font-mono text-xs text-muted-foreground">{c.getValue() || "—"}</span>,
    }),

    columnHelper.accessor("commands_platform", {
      id: "platform",
      header: HOSTS_COLUMN_LABELS.platform,
      cell: (c) => <span className="font-mono text-xs text-muted-foreground">{c.getValue() || "—"}</span>,
    }),

    columnHelper.accessor("agent_status", {
      id: "agentStatus",
      header: HOSTS_COLUMN_LABELS.agentStatus,
      cell: (c) => {
        const status = String(c.getValue());
        const sleep = c.row.original.sleep;
        return (
          <div className="flex flex-col items-start gap-0.5">
            <StatusBadge status={status} raw className="normal-case" />
            {status === "sleeping" && sleep?.until ? (
              <span className="text-[10px] text-muted-foreground" title={sleep.until}>
                {formatSleepUntil(sleep.until)}
              </span>
            ) : null}
            {sleep?.deferred_reason === "in_flight_job" ? (
              <span className="text-[10px] text-amber-700 dark:text-amber-400">sleep waits for job</span>
            ) : null}
            {status !== "sleeping" && sleep?.status === "scheduled" && sleep.starts_at ? (
              <span className="text-[10px] text-muted-foreground" title={sleep.starts_at}>
                sleeps {new Date(sleep.starts_at).toLocaleString()}
              </span>
            ) : null}
          </div>
        );
      },
    }),

    columnHelper.display({
      id: "environment",
      header: HOSTS_COLUMN_LABELS.environment,
      cell: ({ row }) => {
        const env = row.original.tags?.environment;
        if (env == null) return <span className="text-muted-foreground/30 text-xs">—</span>;
        return <EnvChip env={normalizeEnvForFilter(String(env))} />;
      },
    }),

    columnHelper.display({
      id: "product",
      header: HOSTS_COLUMN_LABELS.product,
      cell: ({ row }) => {
        const product = row.original.tags?.product;
        return product != null ? (
          <span className="text-xs text-muted-foreground">{String(product)}</span>
        ) : (
          <span className="text-muted-foreground/30 text-xs">—</span>
        );
      },
    }),

    columnHelper.display({
      id: "products",
      header: HOSTS_COLUMN_LABELS.products,
      cell: ({ row }) => {
        const items = (row.original.products || []).filter((p) => p !== "unassigned");
        if (!items.length) return <span className="text-muted-foreground/30 text-xs">—</span>;
        return (
          <span className="text-xs text-muted-foreground font-mono truncate max-w-[160px]" title={items.join(", ")}>
            {items.join(", ")}
          </span>
        );
      },
    }),

    columnHelper.display({
      id: "environments",
      header: HOSTS_COLUMN_LABELS.environments,
      cell: ({ row }) => {
        const items = row.original.environments || [];
        if (!items.length) return <span className="text-muted-foreground/30 text-xs">—</span>;
        return (
          <div className="flex flex-wrap gap-1 max-w-[180px]">
            {items.map((env) => (
              <EnvChip key={env} env={env} />
            ))}
          </div>
        );
      },
    }),

    columnHelper.display({
      id: "liveCount",
      header: HOSTS_COLUMN_LABELS.liveCount,
      cell: ({ row }) => (
        <span className="font-mono text-xs text-emerald-400">{row.original.service_counts.live}</span>
      ),
    }),

    columnHelper.display({
      id: "missingCount",
      header: HOSTS_COLUMN_LABELS.missingCount,
      cell: ({ row }) => (
        <span className="font-mono text-xs text-amber-400">{row.original.service_counts.missing}</span>
      ),
    }),

    columnHelper.display({
      id: "deadCount",
      header: HOSTS_COLUMN_LABELS.deadCount,
      cell: ({ row }) => (
        <span className="font-mono text-xs text-red-400">{row.original.service_counts.dead}</span>
      ),
    }),

    columnHelper.display({
      id: "metricsAt",
      header: HOSTS_COLUMN_LABELS.metricsAt,
      cell: ({ row }) => (
        <span className="font-mono text-xs text-muted-foreground">
          {formatRelativeTime(row.original.metrics?.collected_at ?? null)}
        </span>
      ),
    }),

    columnHelper.display({
      id: "hostTags",
      header: HOSTS_COLUMN_LABELS.hostTags,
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
      header: HOSTS_COLUMN_LABELS.tagName,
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
      id: "injectoVer",
      header: HOSTS_COLUMN_LABELS.injectoVer,
      cell: ({ row }) => {
        const v = row.original.injecto?.injecto_version;
        return v ? (
          <span className="font-mono text-xs text-muted-foreground">{v}</span>
        ) : (
          <span className="text-muted-foreground/30 text-xs">—</span>
        );
      },
    }),

    columnHelper.display({
      id: "mediaLook",
      header: HOSTS_COLUMN_LABELS.mediaLook,
      cell: ({ row }) => {
        const v = row.original.injecto?.medialook_version;
        return v ? (
          <span className="font-mono text-xs text-muted-foreground">{v}</span>
        ) : (
          <span className="text-muted-foreground/30 text-xs">—</span>
        );
      },
    }),

    columnHelper.display({
      id: "mlPlugin",
      header: HOSTS_COLUMN_LABELS.mlPlugin,
      cell: ({ row }) => {
        const v = row.original.injecto?.medialook_plugin;
        return v ? (
          <span className="font-mono text-xs text-muted-foreground">{v}</span>
        ) : (
          <span className="text-muted-foreground/30 text-xs">—</span>
        );
      },
    }),

    columnHelper.display({
      id: "blfishMode",
      header: HOSTS_COLUMN_LABELS.blfishMode,
      cell: ({ row }) => {
        const v = row.original.injecto?.bluefish_mode;
        return v ? (
          <span className="font-mono text-xs text-muted-foreground">{v}</span>
        ) : (
          <span className="text-muted-foreground/30 text-xs">—</span>
        );
      },
    }),

    columnHelper.display({
      id: "blfishDriver",
      header: HOSTS_COLUMN_LABELS.blfishDriver,
      cell: ({ row }) => {
        const v = row.original.injecto?.bluefish_version;
        return v ? (
          <span className="font-mono text-xs text-muted-foreground">{v}</span>
        ) : (
          <span className="text-muted-foreground/30 text-xs">—</span>
        );
      },
    }),

    columnHelper.display({
      id: "nvidiaCount",
      header: HOSTS_COLUMN_LABELS.nvidiaCount,
      cell: ({ row }) => {
        const n = row.original.injecto?.nvidia_gpu_count ?? 0;
        return n > 0 ? (
          <span className="font-mono text-xs text-muted-foreground">{n}</span>
        ) : (
          <span className="text-muted-foreground/30 text-xs">—</span>
        );
      },
    }),

  ];

}



type HostsPageProps = {

  view: HostsView;

  onViewSaved: () => void;

};



export function HostsPage({ view, onViewSaved }: HostsPageProps) {

  usePageTitle(view.title, "Managed hosts, agents, and service drill-down");
  const navigate = useNavigate();
  const { selectedEnvs, selectedProducts, selectedHostTypes, hostTypeOptions, setSelectedEnvs, setSelectedProducts, setSelectedHostTypes, toggleHostType, clearHostTypes } = usePortalFilters();

  const [hosts, setHosts] = useState<HostListItem[]>([]);

  const [error, setError] = useState<string | null>(null);

  const [sorting, setSorting] = useState<SortingState>(() =>

    Array.isArray(view.sorting) ? view.sorting.map((s) => ({ id: s.id, desc: Boolean(s.desc) })) : [],

  );

  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>(() => visibilityFromColumnIds(view.columns));

  const [search, setSearch] = useState("");

  const [statusFilter, setStatusFilter] = useState("all");

  const [rowSelection, setRowSelection] = useState<Set<string>>(() => new Set());

  const [showSaveAs, setShowSaveAs] = useState(false);

  const [showColumns, setShowColumns] = useState(false);

  const [packageJobHosts, setPackageJobHosts] = useState<HostListItem[] | null>(null);

  const [invalidateOpen, setInvalidateOpen] = useState(false);

  const [scheduleAgentIds, setScheduleAgentIds] = useState<string[] | null>(null);

  const [sleepNowAgentIds, setSleepNowAgentIds] = useState<string[] | null>(null);

  const [focusJob, setFocusJob] = useState<{ agentId: string; jobId: string } | null>(null);

  const [saveTitle, setSaveTitle] = useState("");

  const selectAllRef = useRef<HTMLInputElement>(null);



  useEffect(() => {
    setSorting(Array.isArray(view.sorting) ? view.sorting.map((s) => ({ id: s.id, desc: Boolean(s.desc) })) : []);
    setColumnVisibility(visibilityFromColumnIds(view.columns));
    const f = view.filters && typeof view.filters === "object" ? view.filters : {};
    setSearch(typeof f.search === "string" ? f.search : "");
    setStatusFilter(typeof f.status === "string" ? f.status : "all");
    setSelectedEnvs(Array.isArray(f.environments) ? f.environments.map(String) : []);
    setSelectedProducts(Array.isArray(f.products) ? f.products.map(String) : []);
    setSelectedHostTypes(Array.isArray(f.hostTypes) ? f.hostTypes.map(String) : []);
    setRowSelection(new Set());
    setExpandedIds(new Set());
  }, [view.id, view.columns, view.sorting, view.filters, setSelectedEnvs, setSelectedProducts, setSelectedHostTypes]);



  const load = useCallback(async () => {

    try {

      const hostsResp = await fetchHosts();

      setHosts(hostsResp.hosts);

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

    () => applyHostFilters(hosts, search, statusFilter, selectedEnvs, selectedProducts, selectedHostTypes),

    [hosts, search, statusFilter, selectedEnvs, selectedProducts, selectedHostTypes],

  );

  const selectedHostRows = useMemo(
    () => filteredHosts.filter((host) => rowSelection.has(host.agent_id)),
    [filteredHosts, rowSelection],
  );
  const windowsHostIds = selectedHostRows.filter(isWindowsHost).map((host) => host.agent_id);
  const skippedLinux = selectedHostRows.length - windowsHostIds.length;
  const sleepActionTitle = windowsHostIds.length
    ? skippedLinux > 0
      ? `${skippedLinux} Linux host${skippedLinux === 1 ? "" : "s"} skipped. Sleep is Windows only.`
      : undefined
    : "Sleep is only for Windows hosts";
  const hostActionItems: ActionMenuItem[] = [
    {
      label: "Deploy package",
      onClick: () => {
        if (selectedHostRows.length) setPackageJobHosts(selectedHostRows);
      },
    },
    {
      label: "Invalidate",
      danger: true,
      onClick: () => setInvalidateOpen(true),
    },
    {
      label: "New schedule",
      disabled: windowsHostIds.length === 0,
      title: sleepActionTitle,
      onClick: () => setScheduleAgentIds(windowsHostIds),
    },
    {
      label: "Sleep now",
      disabled: windowsHostIds.length === 0,
      title: sleepActionTitle,
      onClick: () => setSleepNowAgentIds(windowsHostIds),
    },
  ];



  const summary = useMemo(

    () => ({

      total: filteredHosts.length,

      healthy: filteredHosts.filter((h) => hostHealth(h) === "healthy").length,

      warning: filteredHosts.filter((h) => hostHealth(h) === "warning").length,

      offline: filteredHosts.filter((h) => hostHealth(h) === "offline").length,

    }),

    [filteredHosts],

  );



  const toggleRowSelect = useCallback((id: string) => {
    setRowSelection((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }, []);

  const toggleExpand = useCallback((id: string) => {
    setExpandedIds((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }, []);

  const handleHostInvalidated = useCallback((agentId: string) => {
    setHosts((prev) => prev.filter((h) => h.agent_id !== agentId));
    setExpandedIds((prev) => {
      const n = new Set(prev);
      n.delete(agentId);
      return n;
    });
    setRowSelection((prev) => {
      const n = new Set(prev);
      n.delete(agentId);
      return n;
    });
  }, []);

  const handleHostsInvalidated = useCallback((agentIds: string[]) => {
    const gone = new Set(agentIds);
    setHosts((prev) => prev.filter((h) => !gone.has(h.agent_id)));
    setExpandedIds((prev) => {
      const n = new Set(prev);
      for (const id of gone) n.delete(id);
      return n;
    });
    setRowSelection((prev) => {
      const n = new Set(prev);
      for (const id of gone) n.delete(id);
      return n;
    });
  }, []);

  const columns = useMemo(
    () => [
      columnHelper.display({ id: "select", header: () => null, cell: () => null }),
      ...buildDataColumns(),
      columnHelper.display({ id: "expander", header: () => null, cell: () => null }),
    ],
    [],
  );



  const allFilteredSelected = filteredHosts.length > 0 && filteredHosts.every((h) => rowSelection.has(h.agent_id));

  const someSelected = filteredHosts.some((h) => rowSelection.has(h.agent_id));



  useEffect(() => {

    if (selectAllRef.current) {

      selectAllRef.current.indeterminate = someSelected && !allFilteredSelected;

    }

  }, [someSelected, allFilteredSelected]);



  function handleSelectAll() {

    if (allFilteredSelected) {

      setRowSelection((prev) => {

        const n = new Set(prev);

        filteredHosts.forEach((h) => n.delete(h.agent_id));

        return n;

      });

    } else {

      setRowSelection((prev) => {

        const n = new Set(prev);

        filteredHosts.forEach((h) => n.add(h.agent_id));

        return n;

      });

    }

  }



  const table = useReactTable({

    data: filteredHosts,

    columns,

    state: { sorting, columnVisibility },

    onSortingChange: setSorting,

    onColumnVisibilityChange: (updater) => {
      setColumnVisibility((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        return { ...next, select: true, expander: true };
      });
    },

    getRowId: (row) => row.agent_id,

    getCoreRowModel: getCoreRowModel(),

    getSortedRowModel: getSortedRowModel(),

  });



  function buildViewPayload(): Pick<HostsView, "filters" | "columns" | "sorting"> {
    return {
      filters: {
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(statusFilter !== "all" ? { status: statusFilter } : {}),
        ...(selectedEnvs.size > 0 ? { environments: [...selectedEnvs] } : {}),
        ...(selectedProducts.size > 0 ? { products: [...selectedProducts] } : {}),
        ...(selectedHostTypes.size > 0 ? { hostTypes: [...selectedHostTypes] } : {}),
      },
      columns: visibleColumnIds(columnVisibility),
      sorting: sorting.map((s) => ({ id: s.id, desc: s.desc })),
    };
  }

  async function handleSave() {
    try {
      await updateHostsView(view.id, { title: view.title, ...buildViewPayload() });
      setError(null);
      onViewSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function handleSaveAs() {
    const title = saveTitle.trim();
    if (!title) return;
    try {
      await saveHostsView({ title, ...buildViewPayload() });
      setShowSaveAs(false);
      setSaveTitle("");
      setError(null);
      onViewSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function handleDelete() {
    if (!window.confirm(`Delete view "${view.title}"?`)) return;
    try {
      await deleteHostsView(view.id);
      setError(null);
      onViewSaved();
      navigate("/hosts/all", { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const viewMenuItems: ActionMenuItem[] = view.readOnly
    ? [{ label: "Save As", onClick: () => { setSaveTitle(""); setShowSaveAs(true); } }]
    : [
        { label: "Save", onClick: () => void handleSave() },
        { label: "Save As", onClick: () => { setSaveTitle(""); setShowSaveAs(true); } },
        { label: "Delete", danger: true, onClick: () => void handleDelete() },
      ];



  return (

    <div className="space-y-4">

      <div className="flex gap-3 flex-wrap">

        <SummaryChip label="Total" value={summary.total} />

        <SummaryChip label="Healthy" value={summary.healthy} valueClassName="text-emerald-400" />

        <SummaryChip label="Warning" value={summary.warning} valueClassName="text-amber-400" />

        <SummaryChip label="Offline" value={summary.offline} valueClassName="text-slate-400" />

        {view.readOnly && view.id !== "all" && (

          <div className="flex items-center gap-1.5 bg-primary/10 border border-primary/20 rounded-md px-3 py-1.5">

            <span className="text-xs text-primary/80">View:</span>

            <span className="text-xs font-medium text-primary">{view.title}</span>

          </div>

        )}

      </div>



      <div className="flex items-center gap-2 flex-wrap">

        <SearchInput value={search} onChange={setSearch} placeholder="Search hosts…" />

        <select

          value={statusFilter}

          onChange={(e) => setStatusFilter(e.target.value)}

          className={cn(inputClassName(), "py-1.5 cursor-pointer")}

        >

          <option value="all">All Statuses</option>

          <option value="healthy">Healthy</option>

          <option value="warning">Warning</option>

          <option value="offline">Offline</option>

        </select>

        {hostTypeOptions.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap" aria-label="Host type filter">
            <span className="text-xs text-muted-foreground shrink-0">Host type:</span>
            <button
              type="button"
              onClick={clearHostTypes}
              className={cn(
                "px-2 py-0.5 rounded text-xs font-medium border transition-all",
                selectedHostTypes.size === 0
                  ? "bg-foreground/10 border-foreground/20 text-foreground"
                  : "bg-transparent border-border/60 text-muted-foreground hover:text-foreground",
              )}
            >
              all
            </button>
            {hostTypeOptions.map((opt) => {
              const active = selectedHostTypes.has(opt);
              return (
                <button
                  key={opt}
                  type="button"
                  onClick={() => toggleHostType(opt)}
                  className={cn(
                    "px-2 py-0.5 rounded text-xs font-medium border transition-all",
                    active
                      ? "bg-muted border-border text-foreground"
                      : "bg-transparent border-border/50 text-muted-foreground hover:border-border hover:text-foreground",
                  )}
                >
                  {opt}
                </button>
              );
            })}
          </div>
        )}

        <div className="ml-auto flex items-center gap-2 flex-wrap">

          {rowSelection.size > 0 && (

            <span className="text-xs text-muted-foreground">

              <span className="text-primary font-semibold">{rowSelection.size}</span> selected

            </span>

          )}

          <span className="text-xs text-muted-foreground">{filteredHosts.length} hosts</span>



          <ActionMenu
            disabled={rowSelection.size === 0}
            buttonClassName={cn(
              "w-auto h-auto px-2.5 py-1.5 rounded-md text-xs font-medium border transition-all",
              rowSelection.size > 0
                ? "bg-primary/20 border-primary/40 text-primary hover:bg-primary/30"
                : "bg-muted/20 border-border/50 text-muted-foreground/40",
            )}
            trigger={
              <span>
                {rowSelection.size > 0
                  ? `Do on ${rowSelection.size} selected host${rowSelection.size === 1 ? "" : "s"}`
                  : "Do on selected hosts"}
              </span>
            }
            items={hostActionItems}
          />

          <InvalidateSelectedHostsButton
            hideTrigger
            open={invalidateOpen}
            onOpenChange={setInvalidateOpen}
            hosts={selectedHostRows.map((h) => ({
              agentId: h.agent_id,
              displayName: h.display_hostname || h.agent_id,
            }))}
            onInvalidated={handleHostsInvalidated}
          />

          <button type="button" className={btnGhostClassName()} onClick={() => setShowColumns(true)}>

            <Columns3 className="w-3.5 h-3.5" />

            Columns

          </button>



          <ActionMenu items={viewMenuItems} />

        </div>

      </div>



      {error && <div className="text-sm text-red-400">{error}</div>}



      <DataTableShell>

        <div className="overflow-x-auto">

          <table className="w-full text-sm border-collapse">

            <thead>

              {table.getHeaderGroups().map((hg) => (

                <tr key={hg.id} className="border-b border-border bg-muted/40">

                  {hg.headers.map((header) => {

                    if (header.column.id === "select") {

                      return (

                        <th key={header.id} className="w-10 pl-3 pr-2 py-2.5">

                          <input

                            ref={selectAllRef}

                            type="checkbox"

                            checked={allFilteredSelected}

                            onChange={handleSelectAll}

                            className="w-3.5 h-3.5 accent-primary cursor-pointer"

                          />

                        </th>

                      );

                    }

                    if (header.column.id === "expander") {

                      return <TableTh key={header.id} className="w-8" />;

                    }

                    return (

                      <TableTh

                        key={header.id}

                        className={header.column.getCanSort() ? "cursor-pointer select-none" : undefined}

                      >

                        {header.isPlaceholder ? null : (

                          <span

                            className="inline-flex items-center gap-1"

                            onClick={header.column.getToggleSortingHandler()}

                            onKeyDown={(e) => {

                              if (e.key === "Enter" || e.key === " ") header.column.getToggleSortingHandler()?.(e);

                            }}

                            role={header.column.getCanSort() ? "button" : undefined}

                            tabIndex={header.column.getCanSort() ? 0 : undefined}

                          >

                            {flexRender(header.column.columnDef.header, header.getContext())}

                            {{ asc: " ↑", desc: " ↓" }[header.column.getIsSorted() as string] ?? null}

                          </span>

                        )}

                      </TableTh>

                    );

                  })}

                </tr>

              ))}

            </thead>

            <tbody>

              {table.getRowModel().rows.length === 0 && (

                <tr>

                  <td colSpan={columns.length} className="px-3 py-8 text-center text-muted-foreground/50">

                    No hosts match this view

                  </td>

                </tr>

              )}

              {table.getRowModel().rows.map((row) => {

                const agentId = row.original.agent_id;

                const isChecked = rowSelection.has(agentId);

                const isOpen = expandedIds.has(agentId);

                return (

                  <Fragment key={row.id}>

                    <tr

                      className={cn(

                        "border-b border-border/50 transition-colors group",

                        isOpen ? "bg-muted/10 border-b-0" : isChecked ? "bg-primary/5 hover:bg-primary/10" : "hover:bg-muted/20",

                      )}

                    >

                      {row.getVisibleCells().map((cell) => {

                        if (cell.column.id === "select") {

                          return (

                            <TableTd
                              key={cell.id}
                              className={cn(
                                "w-10 pl-3 pr-2 py-2.5",
                                isOpen && "border-l-2 border-l-primary",
                              )}
                            >

                              <input

                                type="checkbox"

                                checked={isChecked}

                                onChange={() => toggleRowSelect(row.original.agent_id)}

                                onClick={(e) => e.stopPropagation()}

                                className="w-3.5 h-3.5 accent-primary cursor-pointer"

                              />

                            </TableTd>

                          );

                        }

                        if (cell.column.id === "expander") {

                          return (

                            <TableTd key={cell.id} className="w-8 px-2 py-2.5">

                              <button
                                type="button"
                                className="flex items-center justify-center w-full h-full"
                                onClick={() => toggleExpand(agentId)}
                                aria-expanded={isOpen}
                                aria-label={isOpen ? "Collapse host details" : "Expand host details"}
                              >
                                <ChevronRight
                                  className={cn(
                                    "w-3.5 h-3.5 text-muted-foreground/30 group-hover:text-muted-foreground/70 transition-all",
                                    isOpen && "rotate-90",
                                  )}
                                />
                              </button>

                            </TableTd>

                          );

                        }

                        return (

                          <TableTd key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</TableTd>

                        );

                      })}

                    </tr>

                    {isOpen && (

                      <tr key={`${row.id}-expanded`}>

                        <td colSpan={row.getVisibleCells().length} className="p-0 border-l-2 border-l-primary">

                          <ExpandedHostPanel

                            host={row.original}

                            defaultTab={view.expandedRow?.defaultTab === "jobs" ? "jobs" : "services"}

                            focusJobId={focusJob?.agentId === agentId ? focusJob.jobId : undefined}

                            onOpenPackageJob={() => setPackageJobHosts([row.original])}

                            onRestartHostQueued={(jobId) => setFocusJob({ agentId, jobId })}

                            onInvalidated={() => handleHostInvalidated(agentId)}

                          />

                        </td>

                      </tr>

                    )}

                  </Fragment>

                );

              })}

            </tbody>

          </table>

        </div>

      </DataTableShell>



      {showColumns && (

        <Modal title="Columns" onClose={() => setShowColumns(false)}>

          <div className="space-y-2 max-h-64 overflow-auto">

            {HOSTS_COLUMN_IDS.map((id) => (

              <label key={id} className="flex items-center gap-2 text-sm cursor-pointer text-foreground">

                <input

                  type="checkbox"

                  checked={columnVisibility[id] !== false}

                  onChange={(e) =>

                    setColumnVisibility((prev) => ({

                      ...prev,

                      [id]: e.target.checked,

                    }))

                  }

                  className="w-3.5 h-3.5 accent-primary"

                />

                {HOSTS_COLUMN_LABELS[id]}

              </label>

            ))}

          </div>

          <div className="flex justify-end mt-3">

            <button type="button" className={btnPrimaryClassName()} onClick={() => setShowColumns(false)}>

              Done

            </button>

          </div>

        </Modal>

      )}



      {showSaveAs && (

        <Modal title="Save view as" onClose={() => setShowSaveAs(false)}>

          <input

            className={cn(inputClassName(), "w-full px-3 py-2")}

            placeholder="View name"

            value={saveTitle}

            onChange={(e) => setSaveTitle(e.target.value)}

          />

          <div className="flex justify-end gap-2 mt-3">

            <button type="button" className="px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground" onClick={() => setShowSaveAs(false)}>

              Cancel

            </button>

            <button type="button" className={btnPrimaryClassName()} onClick={() => void handleSaveAs()}>

              Save

            </button>

          </div>

        </Modal>

      )}

      {scheduleAgentIds && (
        <HostScheduleModal
          agentIds={scheduleAgentIds}
          skippedLinux={skippedLinux}
          onClose={() => setScheduleAgentIds(null)}
        />
      )}

      {sleepNowAgentIds && (
        <HostSleepNowModal
          agentIds={sleepNowAgentIds}
          skippedLinux={skippedLinux}
          onClose={() => setSleepNowAgentIds(null)}
        />
      )}

      {packageJobHosts && packageJobHosts.length > 0 && (
        <PackageJobModal
          hosts={packageJobHosts}
          onClose={() => setPackageJobHosts(null)}
          onQueued={(agentIds, jobId) => {
            if (agentIds.length === 1) {
              setFocusJob({ agentId: agentIds[0], jobId });
            }
            setExpandedIds((prev) => {
              const next = new Set(prev);
              for (const id of agentIds) next.add(id);
              return next;
            });
          }}
        />
      )}

    </div>

  );

}



function isWindowsHost(host: HostListItem) {
  return host.os_family === "windows" || host.commands_platform === "win";
}

function sleepActionMessage(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg === "agent_has_schedule") {
    return "One of these hosts already has a weekly rule. Edit that rule on the Sleep page.";
  }
  if (msg === "platform_not_windows") return "Sleep applies only to Windows hosts.";
  return msg;
}

const SLEEP_PRESETS = [
  { id: "30m", label: "30 minutes" },
  { id: "1h", label: "1 hour" },
  { id: "4h", label: "4 hours" },
  { id: "tomorrow", label: "Until 00:00 UTC" },
] as const;

function HostScheduleModal({
  agentIds,
  skippedLinux,
  onClose,
}: {
  agentIds: string[];
  skippedLinux: number;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [sleepAt, setSleepAt] = useState("20:00");
  const [wakeAt, setWakeAt] = useState("07:00");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      await createSleepSchedule({
        name: name.trim(),
        days,
        sleep_at: sleepAt,
        wake_at: wakeAt,
        agent_ids: agentIds,
      });
      onClose();
    } catch (err) {
      setError(sleepActionMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="New schedule" onClose={onClose}>
      <p className="text-[11px] text-muted-foreground">
        {agentIds.length} Windows host{agentIds.length === 1 ? "" : "s"}. Times are UTC. A running job is not interrupted.
        You can edit this rule later on the Sleep page.
        {skippedLinux > 0 ? ` ${skippedLinux} Linux host${skippedLinux === 1 ? "" : "s"} in the selection are not included.` : ""}
      </p>
      <label className="block text-xs text-muted-foreground">
        Name
        <input className={inputClassName("w-full mt-1")} value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <div className="flex flex-wrap gap-1">
        {[1, 2, 3, 4, 5, 6, 7].map((day) => {
          const on = days.includes(day);
          return (
            <button
              key={day}
              type="button"
              className={on ? btnPrimaryClassName() : btnGhostClassName()}
              onClick={() => setDays(on ? days.filter((item) => item !== day) : [...days, day].sort())}
            >
              {dayLabel(day)}
            </button>
          );
        })}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs text-muted-foreground">
          Sleep at (UTC)
          <input className={inputClassName("w-full mt-1")} value={sleepAt} onChange={(event) => setSleepAt(event.target.value)} />
        </label>
        <label className="text-xs text-muted-foreground">
          Wake at (UTC)
          <input className={inputClassName("w-full mt-1")} value={wakeAt} onChange={(event) => setWakeAt(event.target.value)} />
        </label>
      </div>
      {error ? <div className="text-sm text-red-400">{error}</div> : null}
      <button type="button" className={btnPrimaryClassName()} disabled={busy || !name.trim() || !days.length} onClick={() => void create()}>
        {busy ? "Creating…" : "Create"}
      </button>
    </Modal>
  );
}

function HostSleepNowModal({
  agentIds,
  skippedLinux,
  onClose,
}: {
  agentIds: string[];
  skippedLinux: number;
  onClose: () => void;
}) {
  const [preset, setPreset] = useState<(typeof SLEEP_PRESETS)[number]["id"]>("1h");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await createSleepNow({ agent_ids: agentIds, preset });
      onClose();
    } catch (err) {
      setError(sleepActionMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Sleep now" onClose={onClose}>
      <p className="text-[11px] text-muted-foreground">
        {agentIds.length} Windows host{agentIds.length === 1 ? "" : "s"}. One-time window in UTC. A weekly rule stays in place.
        {skippedLinux > 0 ? ` ${skippedLinux} Linux host${skippedLinux === 1 ? "" : "s"} in the selection are not included.` : ""}
      </p>
      <div className="flex flex-wrap gap-1">
        {SLEEP_PRESETS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={preset === item.id ? btnPrimaryClassName() : btnGhostClassName()}
            onClick={() => setPreset(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {error ? <div className="text-sm text-red-400">{error}</div> : null}
      <button type="button" className={btnPrimaryClassName()} disabled={busy} onClick={() => void submit()}>
        {busy ? "Starting…" : "Sleep"}
      </button>
    </Modal>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {

  return (

    <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50" onClick={onClose}>

      <div

        className="bg-card border border-border rounded-lg p-4 w-full max-w-md space-y-3 shadow-xl"

        onClick={(e) => e.stopPropagation()}

      >

        <h2 className="font-medium text-foreground">{title}</h2>

        {children}

      </div>

    </div>

  );

}

