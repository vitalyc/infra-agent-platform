import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createSleepWindows,
  extendSleepWindows,
  fetchHosts,
  fetchSleepWindows,
  wakeSleepWindows,
  type HostListItem,
  type SleepWindow,
} from "../api/client";
import { btnGhostClassName, btnPrimaryClassName, inputClassName } from "../components/ui/portalUi";
import { usePageTitle } from "../lib/pageTitle";
import { cn, statusBadgeClass } from "../lib/statusUi";

const POLL_MS = 15000;
const ZONE_CHOICES = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Asia/Jerusalem",
  "Europe/London",
];

function browserZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Wall-clock `YYYY-MM-DDTHH:mm` in `timeZone` → UTC Date. */
function zonedLocalToUtc(localValue: string, timeZone: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(localValue.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcGuess));
  const pick = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(pick("year"), pick("month") - 1, pick("day"), pick("hour"), pick("minute"), pick("second"));
  if (!Number.isFinite(asUtc)) return null;
  return new Date(utcGuess - (asUtc - utcGuess));
}

function formatInZone(iso: string, timeZone: string) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function hostLabel(host: HostListItem | undefined, agentId: string) {
  return host?.display_hostname || agentId;
}

export function SleepPage() {
  usePageTitle("Sleep", "Pause agent traffic and probes for a window. The process stays up.");
  const zones = useMemo(() => Array.from(new Set([browserZone(), ...ZONE_CHOICES])), []);
  const [timeZone, setTimeZone] = useState(() => browserZone());
  const [mode, setMode] = useState<"hours" | "range">("hours");
  const [hours, setHours] = useState(4);
  const [startsLocal, setStartsLocal] = useState("");
  const [untilLocal, setUntilLocal] = useState("");
  const [injectoOnly, setInjectoOnly] = useState(true);
  const [query, setQuery] = useState("");
  const [hosts, setHosts] = useState<HostListItem[]>([]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [windows, setWindows] = useState<SleepWindow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [extendUntil, setExtendUntil] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const [hostResp, windowResp] = await Promise.all([fetchHosts(), fetchSleepWindows()]);
    setHosts(hostResp.hosts);
    setWindows(windowResp.windows);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await load();
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    const timer = setInterval(() => {
      load().catch((e) => setError(e instanceof Error ? e.message : String(e)));
    }, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [load]);

  const hostById = useMemo(() => {
    const map = new Map<string, HostListItem>();
    for (const host of hosts) map.set(host.agent_id, host);
    return map;
  }, [hosts]);

  const visibleHosts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return hosts.filter((host) => {
      if (injectoOnly && host.host_type !== "injecto") return false;
      if (!q) return true;
      const hay = `${host.display_hostname || ""} ${host.agent_id}`.toLowerCase();
      return hay.includes(q);
    });
  }, [hosts, injectoOnly, query]);

  const batches = useMemo(() => {
    const groups = new Map<string, SleepWindow[]>();
    for (const w of windows) {
      const key = w.batch_id || w.window_id;
      const list = groups.get(key) || [];
      list.push(w);
      groups.set(key, list);
    }
    return Array.from(groups.entries());
  }, [windows]);

  function toggle(agentId: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(agentId)) next.delete(agentId);
      else next.add(agentId);
      return next;
    });
  }

  async function onCreate() {
    setError(null);
    const agentIds = Array.from(selected);
    if (!agentIds.length) {
      setError("Select at least one host");
      return;
    }
    let startsAt: Date;
    let until: Date;
    if (mode === "hours") {
      const n = Number(hours);
      if (!Number.isFinite(n) || n <= 0) {
        setError("Hours must be greater than zero");
        return;
      }
      startsAt = new Date();
      until = new Date(startsAt.getTime() + n * 60 * 60 * 1000);
    } else {
      const start = zonedLocalToUtc(startsLocal, timeZone);
      const end = zonedLocalToUtc(untilLocal, timeZone);
      if (!start || !end || end.getTime() <= start.getTime()) {
        setError("Choose a from/to range in the selected timezone");
        return;
      }
      startsAt = start;
      until = end;
    }
    setBusy(true);
    try {
      await createSleepWindows({
        agent_ids: agentIds,
        starts_at: startsAt.toISOString(),
        until: until.toISOString(),
        timezone: timeZone,
      });
      setSelected(new Set());
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onWake(batchId: string) {
    setError(null);
    setBusy(true);
    try {
      await wakeSleepWindows({ batch_id: batchId });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function onExtend(batchId: string, hoursMore: number, localValue?: string) {
    setError(null);
    const group = windows.filter((w) => (w.batch_id || w.window_id) === batchId);
    const currentUntil = group.reduce((max, w) => Math.max(max, Date.parse(w.until) || 0), 0);
    let until: Date | null = null;
    if (localValue) {
      until = zonedLocalToUtc(localValue, timeZone);
    } else if (Number.isFinite(currentUntil)) {
      const base = Math.max(currentUntil, Date.now());
      until = new Date(base + hoursMore * 60 * 60 * 1000);
    }
    if (!until || !Number.isFinite(until.getTime())) {
      setError("Choose a later end time");
      return;
    }
    setBusy(true);
    try {
      await extendSleepWindows({ batch_id: batchId, until: until.toISOString() });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 max-w-5xl">
      <p className="text-sm text-muted-foreground">
        The agent process stays running and the local Injecto API stays up. Heartbeats, log upload,
        job polls, and Windows probes stop until the window ends. A short check every 10 minutes lets
        you wake or extend the window. After it ends, queued jobs run on their own. Waking early can
        take up to 10 minutes.
      </p>

      {error ? <div className="text-sm text-red-500">{error}</div> : null}

      <section className="rounded-lg border border-border bg-card p-4 space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs text-muted-foreground flex flex-col gap-1">
            Timezone
            <select
              className={inputClassName("px-2 py-1.5")}
              value={timeZone}
              onChange={(e) => setTimeZone(e.target.value)}
            >
              {zones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              className={mode === "hours" ? btnPrimaryClassName() : btnGhostClassName()}
              onClick={() => setMode("hours")}
            >
              For N hours
            </button>
            <button
              type="button"
              className={mode === "range" ? btnPrimaryClassName() : btnGhostClassName()}
              onClick={() => setMode("range")}
            >
              From / to
            </button>
          </div>
          {mode === "hours" ? (
            <label className="text-xs text-muted-foreground flex flex-col gap-1">
              Hours
              <input
                type="number"
                min={1}
                step={1}
                className={inputClassName("px-2 py-1.5 w-24")}
                value={hours}
                onChange={(e) => setHours(Number(e.target.value))}
              />
            </label>
          ) : (
            <>
              <label className="text-xs text-muted-foreground flex flex-col gap-1">
                From
                <input
                  type="datetime-local"
                  className={inputClassName("px-2 py-1.5")}
                  value={startsLocal}
                  onChange={(e) => setStartsLocal(e.target.value)}
                />
              </label>
              <label className="text-xs text-muted-foreground flex flex-col gap-1">
                To
                <input
                  type="datetime-local"
                  className={inputClassName("px-2 py-1.5")}
                  value={untilLocal}
                  onChange={(e) => setUntilLocal(e.target.value)}
                />
              </label>
            </>
          )}
          {mode === "hours" ? (
            <div className="flex gap-1">
              {[4, 8].map((n) => (
                <button key={n} type="button" className={btnGhostClassName()} onClick={() => setHours(n)}>
                  {n}h
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            className={inputClassName("px-2 py-1.5 w-64")}
            placeholder="Filter hosts"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <label className="text-xs text-muted-foreground flex items-center gap-2">
            <input type="checkbox" checked={injectoOnly} onChange={(e) => setInjectoOnly(e.target.checked)} />
            Injecto only
          </label>
          <span className="text-xs text-muted-foreground">{selected.size} selected</span>
          <button type="button" className={btnPrimaryClassName()} disabled={busy} onClick={() => onCreate()}>
            Schedule sleep
          </button>
        </div>

        <div className="max-h-64 overflow-auto rounded-md border border-border">
          {visibleHosts.length ? (
            <ul className="divide-y divide-border">
              {visibleHosts.map((host) => (
                <li key={host.agent_id}>
                  <label className="flex items-center gap-2 px-2 py-1.5 text-sm cursor-pointer hover:bg-muted/40">
                    <input
                      type="checkbox"
                      checked={selected.has(host.agent_id)}
                      onChange={() => toggle(host.agent_id)}
                    />
                    <span className="truncate">{hostLabel(host, host.agent_id)}</span>
                    <span className="ml-auto font-mono text-[10px] text-muted-foreground truncate">{host.agent_id}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <div className="px-3 py-6 text-sm text-muted-foreground">No hosts match.</div>
          )}
        </div>
      </section>

      <section className="space-y-2">
        {batches.length ? (
          batches.map(([batchId, group]) => {
            const open = group.some((w) => w.status === "scheduled" || w.status === "sleeping");
            const zone = group[0]?.timezone || timeZone;
            return (
              <article key={batchId} className="rounded-lg border border-border bg-card p-3 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[10px] text-muted-foreground">{batchId}</span>
                  <span className="text-xs text-muted-foreground">
                    {formatInZone(group[0].starts_at, zone)} → {formatInZone(group[0].until, zone)} ({zone})
                  </span>
                  {open ? (
                    <>
                      <button type="button" className={btnGhostClassName()} disabled={busy} onClick={() => onWake(batchId)}>
                        Wake
                      </button>
                      <button
                        type="button"
                        className={btnGhostClassName()}
                        disabled={busy}
                        onClick={() => onExtend(batchId, 2)}
                      >
                        +2h
                      </button>
                      <input
                        type="datetime-local"
                        className={inputClassName("px-2 py-1 text-xs")}
                        value={extendUntil[batchId] || ""}
                        onChange={(e) => setExtendUntil((prev) => ({ ...prev, [batchId]: e.target.value }))}
                      />
                      <button
                        type="button"
                        className={btnGhostClassName()}
                        disabled={busy || !extendUntil[batchId]}
                        onClick={() => onExtend(batchId, 0, extendUntil[batchId])}
                      >
                        Extend to
                      </button>
                    </>
                  ) : null}
                </div>
                <ul className="space-y-1">
                  {group.map((w) => (
                    <li key={w.window_id} className="flex flex-wrap items-center gap-2 text-sm">
                      <span className={cn("px-1.5 py-0.5 rounded border text-[10px] font-mono uppercase", statusBadgeClass(w.status))}>
                        {w.status}
                      </span>
                      <span>{hostLabel(hostById.get(w.agent_id), w.agent_id)}</span>
                      {w.deferred_reason === "in_flight_job" ? (
                        <span className="text-[10px] text-amber-700 dark:text-amber-400">waits for the current job</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </article>
            );
          })
        ) : (
          <div className="text-sm text-muted-foreground">No sleep windows.</div>
        )}
      </section>
    </div>
  );
}
