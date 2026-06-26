import { useEffect, useMemo, useState } from "react";
import type { SortingState } from "@tanstack/react-table";
import { fetchServices } from "../api/client";
import { ServiceInstanceTable } from "../components/ServiceInstanceTable";
import { inputClassName } from "../components/ui/portalUi";
import { usePageTitle } from "../lib/pageTitle";
import { matchesPortalEnvFilter, matchesPortalProductFilter, usePortalFilters } from "../lib/portalFilters";
import { serviceProduct, serviceProductLabel } from "../lib/serviceProduct";
import { resolveServiceVersion } from "../lib/serviceVersion";

const POLL_MS = 15000;

function roleLabel(row: { tags?: Record<string, unknown> }) {
  return row.tags?.role != null ? String(row.tags.role) : null;
}

export function ServicesPage() {
  usePageTitle("Services", `Flat inventory of every service instance · refresh ${POLL_MS / 1000}s`);
  const { selectedEnvs, selectedProducts } = usePortalFilters();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof fetchServices>>["services"]>([]);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filterStatus, setFilterStatus] = useState("all");
  const [sorting, setSorting] = useState<SortingState>([{ id: "service", desc: false }]);
  const [pollPaused, setPollPaused] = useState(false);

  const load = () =>
    fetchServices()
      .then((d) => {
        setRows(d.services);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    if (pollPaused) return;
    const timer = window.setInterval(load, POLL_MS);
    return () => window.clearInterval(timer);
  }, [pollPaused]);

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
      if (!matchesPortalEnvFilter(r.environment, selectedEnvs)) return false;
      if (!matchesPortalProductFilter(serviceProduct(r), selectedProducts)) return false;
      if (!q) return true;
      const product = serviceProductLabel(r);
      const hay = [
        r.host,
        r.display_hostname,
        r.service,
        r.instance_key,
        resolveServiceVersion(r),
        product,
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
  }, [rows, search, filterStatus, selectedEnvs, selectedProducts]);

  return (
    <div className="space-y-4">
      <div className="flex gap-3 flex-wrap">
        {[
          { label: "Total", value: summary.total, color: "text-foreground" },
          { label: "Live", value: summary.live, color: "text-emerald-400" },
          { label: "Missing", value: summary.missing, color: "text-amber-400" },
          { label: "Dead", value: summary.dead, color: "text-red-400" },
        ].map(({ label, value, color }) => (
          <div key={label} className="flex items-center gap-1.5 bg-muted/40 border border-border rounded-md px-3 py-1.5">
            <span className="text-xs text-muted-foreground">{label}</span>
            <span className={`text-sm font-semibold font-mono ${color}`}>{value}</span>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          className={inputClassName("px-3 py-1.5 min-w-[220px]")}
          placeholder="Search services…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className={inputClassName("px-3 py-1.5 cursor-pointer")}
          value={filterStatus}
          onChange={(e) => setFilterStatus(e.target.value)}
        >
          <option value="all">All statuses</option>
          <option value="live">Live</option>
          <option value="missing">Missing</option>
          <option value="dead">Dead</option>
        </select>
        <span className="text-xs text-muted-foreground ml-auto">{filtered.length} instances</span>
      </div>

      {error && <div className="text-destructive text-sm">{error}</div>}

      <ServiceInstanceTable
        rows={filtered}
        sorting={sorting}
        onSortingChange={setSorting}
        emptyMessage="No services match filters"
        onServiceChanged={load}
        onModalActiveChange={setPollPaused}
      />
    </div>
  );
}
