import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { fetchAlerts, type MetricAlertEvent, type MetricAlertThresholds, type MetricTopService } from "../api/client";
import { DataTableShell, SearchInput, SummaryChip, inputClassName } from "../components/ui/portalUi";
import { usePageTitle } from "../lib/pageTitle";
import { formatRelativeTime } from "../lib/hostUi";
import { cn } from "../lib/statusUi";

const POLL_MS = 15000;
const JERUSALEM_TZ = "Asia/Jerusalem";

function formatDualTime(iso: string | null | undefined): { utc: string; idt: string; rel: string } {
  if (!iso) return { utc: "—", idt: "—", rel: "—" };
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return { utc: "—", idt: "—", rel: "—" };
  const utc = d.toLocaleString("en-GB", {
    timeZone: "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const idt = d.toLocaleString("en-GB", {
    timeZone: JERUSALEM_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return { utc: `${utc} UTC`, idt: `${idt} IDT`, rel: formatRelativeTime(iso) };
}

function durationLabel(startedAt: string, endedAt: string | null): string {
  const start = Date.parse(startedAt);
  const end = endedAt ? Date.parse(endedAt) : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return "—";
  const sec = Math.max(0, Math.round((end - start) / 1000));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.round(sec / 60)}m`;
  return `${(sec / 3600).toFixed(1)}h`;
}

function formatCounterSnippet(counters: Record<string, unknown> | null | undefined): string | null {
  if (!counters || typeof counters !== "object") return null;
  const parts: string[] = [];
  if (counters.requests_per_minute != null) parts.push(`${counters.requests_per_minute} rpm`);
  if (counters.bytes_in_per_minute != null) {
    parts.push(`↓${formatBytes(Number(counters.bytes_in_per_minute))}/m`);
  }
  if (counters.bytes_out_per_minute != null) {
    parts.push(`↑${formatBytes(Number(counters.bytes_out_per_minute))}/m`);
  }
  return parts.length ? parts.join(" · ") : null;
}

function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${Math.round(n)}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${(n / (1024 * 1024)).toFixed(1)}MB`;
}

function topServiceLabel(svc: MetricTopService | undefined): { title: string; meta: string | null } {
  if (!svc) return { title: "—", meta: null };
  const title = `${svc.service_type}`;
  const bits: string[] = [];
  if (svc.cpu_percent != null) bits.push(`cpu ${svc.cpu_percent}%`);
  if (svc.memory_mb != null) bits.push(`mem ${svc.memory_mb}MB`);
  const counters = formatCounterSnippet(svc.counters);
  if (counters) bits.push(counters);
  return { title, meta: bits.length ? bits.join(" · ") : null };
}

export function AlertsPage() {
  usePageTitle("Alerts", `Host metric episodes · refresh ${POLL_MS / 1000}s`);
  const [searchParams, setSearchParams] = useSearchParams();
  const hostFromUrl = searchParams.get("host") || searchParams.get("agent_id") || "";
  const [alerts, setAlerts] = useState<MetricAlertEvent[]>([]);
  const [thresholds, setThresholds] = useState<MetricAlertThresholds | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filterKind, setFilterKind] = useState("all");
  const [filterHost, setFilterHost] = useState(hostFromUrl || "all");
  const [filterEnv, setFilterEnv] = useState("all");

  useEffect(() => {
    if (hostFromUrl) setFilterHost(hostFromUrl);
  }, [hostFromUrl]);

  const load = useCallback(async () => {
    try {
      const data = await fetchAlerts({
        agent_id: filterHost !== "all" ? filterHost : undefined,
        kind: filterKind !== "all" ? filterKind : undefined,
        environment: filterEnv !== "all" ? filterEnv : undefined,
      });
      setAlerts(data.alerts || []);
      if (data.thresholds) setThresholds(data.thresholds);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [filterHost, filterKind, filterEnv]);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, POLL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const hostOptions = useMemo(() => {
    const hosts = new Set<string>();
    for (const a of alerts) {
      if (a.agent_id) hosts.add(a.agent_id);
    }
    if (hostFromUrl) hosts.add(hostFromUrl);
    return Array.from(hosts).sort();
  }, [alerts, hostFromUrl]);

  const envOptions = useMemo(() => {
    const envs = new Set<string>();
    for (const a of alerts) {
      for (const e of a.environments || []) envs.add(String(e));
    }
    return Array.from(envs).sort();
  }, [alerts]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return alerts.filter((a) => {
      if (!q) return true;
      const top = a.top_services?.[0];
      const hay = [
        a.agent_id,
        a.display_hostname,
        a.kind,
        top?.service_type,
        top?.instance_key,
        ...(a.environments || []),
        ...(a.products || []),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [alerts, search]);

  const summary = useMemo(() => {
    const open = alerts.filter((a) => !a.ended_at).length;
    const cpu = alerts.filter((a) => a.kind === "cpu").length;
    const memory = alerts.filter((a) => a.kind === "memory").length;
    return { total: alerts.length, open, cpu, memory };
  }, [alerts]);

  function onHostFilterChange(value: string) {
    setFilterHost(value);
    const next = new URLSearchParams(searchParams);
    if (value === "all") next.delete("host");
    else next.set("host", value);
    setSearchParams(next, { replace: true });
  }

  return (
    <div className="flex flex-col gap-3 h-full min-h-0">
      <div className="flex flex-wrap items-center gap-2">
        <SummaryChip label="Total" value={summary.total} />
        <SummaryChip label="Open" value={summary.open} valueClassName={summary.open ? "text-amber-400" : undefined} />
        <SummaryChip label="CPU" value={summary.cpu} />
        <SummaryChip label="Memory" value={summary.memory} />
        {thresholds ? (
          <>
            <SummaryChip label="CPU ≥%" value={thresholds.cpu_percent} valueClassName="text-amber-400" />
            <SummaryChip label="Mem ≥%" value={thresholds.memory_percent} valueClassName="text-sky-400" />
          </>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={search} onChange={setSearch} placeholder="Search alerts…" className="w-56" />
        <select
          className={inputClassName()}
          value={filterKind}
          onChange={(e) => setFilterKind(e.target.value)}
          aria-label="Kind"
        >
          <option value="all">All kinds</option>
          <option value="cpu">CPU</option>
          <option value="memory">Memory</option>
        </select>
        <select
          className={inputClassName()}
          value={filterHost}
          onChange={(e) => onHostFilterChange(e.target.value)}
          aria-label="Host"
        >
          <option value="all">All hosts</option>
          {hostOptions.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </select>
        <select
          className={inputClassName()}
          value={filterEnv}
          onChange={(e) => setFilterEnv(e.target.value)}
          aria-label="Environment"
        >
          <option value="all">All environments</option>
          {envOptions.map((e) => (
            <option key={e} value={e}>
              {e}
            </option>
          ))}
        </select>
      </div>

      {error ? <div className="text-sm text-red-400">{error}</div> : null}

      <DataTableShell className="flex-1 min-h-0 overflow-auto">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-card z-10 border-b border-border">
            <tr className="text-left text-xs text-muted-foreground">
              <th className="px-3 py-2 font-medium">When</th>
              <th className="px-3 py-2 font-medium">Kind</th>
              <th className="px-3 py-2 font-medium">Peak</th>
              <th className="px-3 py-2 font-medium">Duration</th>
              <th className="px-3 py-2 font-medium">Host</th>
              <th className="px-3 py-2 font-medium">Top service</th>
              <th className="px-3 py-2 font-medium">Env</th>
              <th className="px-3 py-2 font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-3 py-8 text-center text-muted-foreground/50 text-sm">
                  No metric episodes in the last 72h
                </td>
              </tr>
            ) : (
              filtered.map((a) => {
                const when = formatDualTime(a.started_at);
                const top = topServiceLabel(a.top_services?.[0]);
                const open = !a.ended_at;
                return (
                  <tr key={`${a.agent_id}:${a.id}`} className="border-b border-border/40 hover:bg-foreground/[0.03]">
                    <td className="px-3 py-2 align-top">
                      <div className="font-mono text-[11px] text-foreground">{when.rel}</div>
                      <div className="font-mono text-[10px] text-muted-foreground">{when.utc}</div>
                      <div className="font-mono text-[10px] text-muted-foreground/70">{when.idt}</div>
                    </td>
                    <td className="px-3 py-2 align-top">
                      <span
                        className={cn(
                          "text-xs font-mono uppercase",
                          a.kind === "cpu" ? "text-amber-400" : "text-sky-400",
                        )}
                      >
                        {a.kind}
                      </span>
                    </td>
                    <td className="px-3 py-2 align-top font-mono text-xs tabular-nums">
                      <span className={a.max_value >= 95 ? "text-red-400" : "text-foreground"}>{a.max_value}%</span>
                    </td>
                    <td className="px-3 py-2 align-top font-mono text-xs text-muted-foreground">
                      {durationLabel(a.started_at, a.ended_at)}
                    </td>
                    <td className="px-3 py-2 align-top">
                      <Link
                        to={`/hosts/all`}
                        className="text-xs text-primary hover:underline font-mono"
                        title={a.agent_id}
                      >
                        {a.display_hostname || a.agent_id}
                      </Link>
                      <div className="font-mono text-[10px] text-muted-foreground/60 truncate max-w-[14rem]">
                        {a.agent_id}
                      </div>
                    </td>
                    <td className="px-3 py-2 align-top">
                      <div className="text-xs text-foreground truncate max-w-[16rem]" title={a.top_services?.[0]?.instance_key}>
                        {top.title}
                      </div>
                      {top.meta ? (
                        <div className="font-mono text-[10px] text-muted-foreground truncate max-w-[16rem]">{top.meta}</div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 align-top text-xs text-muted-foreground">
                      {(a.environments || []).join(", ") || "—"}
                    </td>
                    <td className="px-3 py-2 align-top">
                      <span className={cn("text-xs font-mono", open ? "text-amber-400" : "text-muted-foreground")}>
                        {open ? "open" : "closed"}
                      </span>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </DataTableShell>
    </div>
  );
}
