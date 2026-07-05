import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { SortingState } from "@tanstack/react-table";
import { useNavigate } from "react-router-dom";
import { Columns3 } from "lucide-react";
import {
  deleteServicesView,
  fetchServices,
  saveServicesView,
  updateServicesView,
  type ServicesView,
} from "../api/client";
import { ActionMenu, type ActionMenuItem } from "../components/ActionMenu";
import { ServiceInstanceTable } from "../components/ServiceInstanceTable";
import {
  btnGhostClassName,
  btnPrimaryClassName,
  inputClassName,
  SearchInput,
  SummaryChip,
} from "../components/ui/portalUi";
import { usePageTitle } from "../lib/pageTitle";
import { matchesPortalEnvFilter, matchesPortalProductFilter, serviceMatchesPortalScope, usePortalFilters } from "../lib/portalFilters";
import {
  SERVICES_COLUMN_IDS,
  SERVICES_COLUMN_LABELS,
  visibleColumnIds,
  visibilityFromColumnIds,
} from "../lib/serviceView";
import { serviceProduct, serviceProductLabel } from "../lib/serviceProduct";
import { resolveServiceVersion } from "../lib/serviceVersion";
import { cn } from "../lib/statusUi";

const POLL_MS = 15000;

function roleLabel(row: { tags?: Record<string, unknown> }) {
  return row.tags?.role != null ? String(row.tags.role) : null;
}

type ServicesPageProps = {
  view: ServicesView;
  onViewSaved: () => void;
};

export function ServicesPage({ view, onViewSaved }: ServicesPageProps) {
  usePageTitle(view.title, `Flat inventory of every service instance · refresh ${POLL_MS / 1000}s`);
  const navigate = useNavigate();
  const { scope, selectedEnvs, selectedProducts, setSelectedEnvs, setSelectedProducts } = usePortalFilters();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof fetchServices>>["services"]>([]);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filterStatus, setFilterStatus] = useState("all");
  const [sorting, setSorting] = useState<SortingState>(() =>
    Array.isArray(view.sorting) ? view.sorting.map((s) => ({ id: s.id, desc: Boolean(s.desc) })) : [],
  );
  const [columnVisibility, setColumnVisibility] = useState(() => visibilityFromColumnIds(view.columns));
  const [pollPaused, setPollPaused] = useState(false);
  const [showSaveAs, setShowSaveAs] = useState(false);
  const [showColumns, setShowColumns] = useState(false);
  const [saveTitle, setSaveTitle] = useState("");

  useEffect(() => {
    setSorting(Array.isArray(view.sorting) ? view.sorting.map((s) => ({ id: s.id, desc: Boolean(s.desc) })) : []);
    setColumnVisibility(visibilityFromColumnIds(view.columns));
    const f = view.filters && typeof view.filters === "object" ? view.filters : {};
    setSearch(typeof f.search === "string" ? f.search : "");
    setFilterStatus(typeof f.status === "string" ? f.status : "all");
    setSelectedEnvs(Array.isArray(f.environments) ? f.environments.map(String) : []);
    setSelectedProducts(Array.isArray(f.products) ? f.products.map(String) : []);
  }, [view.id, view.columns, view.sorting, view.filters, setSelectedEnvs, setSelectedProducts]);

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

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (!serviceMatchesPortalScope(r, scope)) return false;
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
  }, [rows, scope, search, filterStatus, selectedEnvs, selectedProducts]);

  const summary = useMemo(
    () => ({
      total: filtered.length,
      live: filtered.filter((r) => r.status === "live").length,
      missing: filtered.filter((r) => r.status === "missing").length,
      dead: filtered.filter((r) => r.status === "dead").length,
    }),
    [filtered],
  );

  function buildViewPayload(): Pick<ServicesView, "filters" | "columns" | "sorting"> {
    return {
      filters: {
        ...(search.trim() ? { search: search.trim() } : {}),
        ...(filterStatus !== "all" ? { status: filterStatus } : {}),
        ...(selectedEnvs.size > 0 ? { environments: [...selectedEnvs] } : {}),
        ...(selectedProducts.size > 0 ? { products: [...selectedProducts] } : {}),
      },
      columns: visibleColumnIds(columnVisibility),
      sorting: sorting.map((s) => ({ id: s.id, desc: s.desc })),
    };
  }

  async function handleSave() {
    try {
      await updateServicesView(view.id, { title: view.title, ...buildViewPayload() });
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
      await saveServicesView({ title, ...buildViewPayload() });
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
      await deleteServicesView(view.id);
      setError(null);
      onViewSaved();
      navigate("/services/all", { replace: true });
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
        <SummaryChip label="Live" value={summary.live} valueClassName="text-emerald-400" />
        <SummaryChip label="Missing" value={summary.missing} valueClassName="text-amber-400" />
        <SummaryChip label="Dead" value={summary.dead} valueClassName="text-red-400" />
        {view.readOnly && view.id !== "all" && (
          <div className="flex items-center gap-1.5 bg-primary/10 border border-primary/20 rounded-md px-3 py-1.5">
            <span className="text-xs text-primary/80">View:</span>
            <span className="text-xs font-medium text-primary">{view.title}</span>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={search} onChange={setSearch} placeholder="Search services…" />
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

        <div className="ml-auto flex items-center gap-2 flex-wrap">
          <span className="text-xs text-muted-foreground">{filtered.length} instances</span>
          <button type="button" className={btnGhostClassName()} onClick={() => setShowColumns(true)}>
            <Columns3 className="w-3.5 h-3.5" />
            Columns
          </button>
          <ActionMenu items={viewMenuItems} />
        </div>
      </div>

      {error && <div className="text-destructive text-sm">{error}</div>}

      <ServiceInstanceTable
        rows={filtered}
        sorting={sorting}
        onSortingChange={setSorting}
        columnVisibility={columnVisibility}
        onColumnVisibilityChange={(updater) => {
          setColumnVisibility((prev) => {
            const next = typeof updater === "function" ? updater(prev) : updater;
            return { ...next, actions: true };
          });
        }}
        emptyMessage="No services match filters"
        onServiceChanged={load}
        onModalActiveChange={setPollPaused}
      />

      {showColumns && (
        <Modal title="Columns" onClose={() => setShowColumns(false)}>
          <div className="space-y-2 max-h-64 overflow-auto">
            {SERVICES_COLUMN_IDS.filter((id) => id !== "actions").map((id) => (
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
                {SERVICES_COLUMN_LABELS[id]}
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
            <button
              type="button"
              className="px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground"
              onClick={() => setShowSaveAs(false)}
            >
              Cancel
            </button>
            <button type="button" className={btnPrimaryClassName()} onClick={() => void handleSaveAs()}>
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
        className="bg-card border border-border rounded-lg p-4 w-full max-w-md space-y-3 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="font-medium text-foreground">{title}</h2>
        {children}
      </div>
    </div>
  );
}
