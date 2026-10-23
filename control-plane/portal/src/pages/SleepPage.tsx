import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  createSleepNow,
  createSleepSchedule,
  deleteSleepSchedule,
  fetchSleepBoard,
  setSleepScheduleAgents,
  updateSleepSchedule,
  wakeAgents,
  type SleepBoard,
  type SleepBoardHost,
  type SleepSchedule,
} from "../api/client";
import { btnGhostClassName, btnPrimaryClassName, inputClassName, PageHeader, StatusBadge } from "../components/ui/portalUi";
import { formatRelativeTime } from "../lib/hostUi";
import { usePageTitle } from "../lib/pageTitle";
import { dayLabel, formatHmUtc, formatSleepUntil, sleepSegments } from "../lib/sleepTime";
import { cn } from "../lib/statusUi";

const POLL_MS = 15000;
const DAY_NUMBERS = [1, 2, 3, 4, 5, 6, 7];
const PRESETS = [
  { id: "30m", label: "30 minutes" },
  { id: "1h", label: "1 hour" },
  { id: "4h", label: "4 hours" },
  { id: "tomorrow", label: "Until 00:00 UTC" },
] as const;

function hostName(host: SleepBoardHost) {
  return host.display_hostname || host.agent_id;
}

function listText(values: string[] | undefined) {
  const items = (values || []).map((item) => String(item).trim()).filter((item) => item && item !== "unassigned");
  return items.length ? items.join(", ") : "—";
}

function hostMatchesQuery(host: SleepBoardHost, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const hay = [
    host.display_hostname,
    host.agent_id,
    host.ec2_instance_id,
    host.internal_ip,
    host.public_ip,
    ...(host.environments || []),
    ...(host.products || []),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return hay.includes(needle);
}

function IdentityCells({ host }: { host: SleepBoardHost }) {
  return (
    <>
      <td className="py-1.5 pr-2 font-mono text-xs text-muted-foreground">{host.ec2_instance_id || "—"}</td>
      <td className="py-1.5 pr-2 font-mono text-xs text-muted-foreground">{host.internal_ip || "—"}</td>
      <td className="py-1.5 pr-2 font-mono text-xs text-muted-foreground">{host.public_ip || "—"}</td>
      <td className="py-1.5 pr-2 text-xs text-muted-foreground">{listText(host.environments)}</td>
      <td className="py-1.5 pr-2 text-xs text-muted-foreground">{listText(host.products)}</td>
    </>
  );
}

function rowKind(host: SleepBoardHost) {
  if (host.agent_status === "dead") return "offline";
  if (host.agent_status === "sleeping") return "sleeping";
  if (host.sleep?.deferred_reason === "in_flight_job") return "waiting";
  return "awake";
}

function nextLabel(host: SleepBoardHost) {
  if (!host.next_event) return "—";
  const when = formatHmUtc(host.next_event.at);
  return host.next_event.kind === "wake" ? `Resumes ${when}` : `Quiet ${when}`;
}

export function SleepPage() {
  usePageTitle("Quiet Mode");
  const [board, setBoard] = useState<SleepBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [sleepNowOpen, setSleepNowOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [machineQuery, setMachineQuery] = useState("");

  const load = useCallback(async () => {
    try {
      const next = await fetchSleepBoard();
      setBoard(next);
      setError(null);
      setSelectedId((current) => {
        if (current && next.schedules.some((row) => row.schedule_id === current)) return current;
        return next.schedules[0]?.schedule_id || null;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "sleep_board_failed");
    }
  }, []);

  useEffect(() => {
    load().catch(() => {});
    const poll = setInterval(() => load().catch(() => {}), POLL_MS);
    const clock = setInterval(() => setNowMs(Date.now()), 30000);
    return () => {
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [load]);

  const selected = board?.schedules.find((row) => row.schedule_id === selectedId) || null;
  const hosts = board?.hosts || [];
  const selectedHosts = useMemo(
    () => (selected ? hosts.filter((host) => host.schedule_id === selected.schedule_id) : []),
    [hosts, selected],
  );
  const visibleHosts = useMemo(
    () => selectedHosts.filter((host) => hostMatchesQuery(host, machineQuery)),
    [selectedHosts, machineQuery],
  );
  const freeHosts = useMemo(() => hosts.filter((host) => !host.schedule_id), [hosts]);

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "request_failed");
    } finally {
      setBusy(false);
    }
  }

  const stats = board?.stats;

  return (
    <div onClick={() => setMenuId(null)}>
      <PageHeader
        title="Quiet Mode"
        description="Windows injectors only. Keepalive stays up. Logs, disk probes, and new jobs stop until the window ends. Times are UTC."
        actions={
          <>
            <button type="button" className={btnGhostClassName()} onClick={() => setSleepNowOpen(true)}>
              Enable Quiet Mode Now
            </button>
            <button type="button" className={btnPrimaryClassName()} onClick={() => setScheduleOpen(true)}>
              Quiet Hours
            </button>
          </>
        }
      />
      {error ? <div className="mb-3 text-sm text-red-400">{error}</div> : null}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 mb-4">
        <Stat label="Active now" value={stats?.awake ?? "—"} />
        <Stat label="Quiet now" value={stats?.sleeping ?? "—"} />
        <Stat label="Quiet Hours" value={stats?.active_schedules ?? "—"} />
        <Stat label="Unscheduled" value={stats?.unscheduled ?? "—"} />
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-[280px_1fr] gap-3">
        <div className="rounded-md border border-border bg-card">
          {(board?.schedules || []).map((row) => (
            <button
              key={row.schedule_id}
              type="button"
              className={cn(
                "w-full text-left px-3 py-2 border-b border-border last:border-b-0",
                row.schedule_id === selectedId ? "bg-accent/40" : "hover:bg-accent/20",
              )}
              onClick={() => setSelectedId(row.schedule_id)}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-foreground">{row.name}</span>
                <span className="relative">
                  <span
                    className="text-muted-foreground px-1"
                    onClick={(event) => {
                      event.stopPropagation();
                      setMenuId(menuId === row.schedule_id ? null : row.schedule_id);
                    }}
                  >
                    ···
                  </span>
                  {menuId === row.schedule_id ? (
                    <span
                      className="absolute right-0 top-5 z-10 min-w-28 rounded-md border border-border bg-card p-1 shadow"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="block w-full text-left text-xs px-2 py-1 hover:bg-accent/30"
                        onClick={() => {
                          setMenuId(null);
                          run(() => deleteSleepSchedule(row.schedule_id));
                        }}
                      >
                        Delete
                      </button>
                    </span>
                  ) : null}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap gap-1">
                {DAY_NUMBERS.map((day) => (
                  <span
                    key={day}
                    className={cn(
                      "text-[10px] px-1 rounded",
                      row.days.includes(day) ? "bg-indigo-500/20 text-indigo-200" : "text-muted-foreground/40",
                    )}
                  >
                    {dayLabel(day)}
                  </span>
                ))}
              </div>
              <div className="mt-1 text-[11px] text-muted-foreground">
                {row.sleep_at}–{row.wake_at} UTC · {row.machine_count} machines · {row.enabled ? "enabled" : "paused"}
              </div>
            </button>
          ))}
          {!board?.schedules.length ? <div className="p-3 text-sm text-muted-foreground">No Quiet Hours yet.</div> : null}
        </div>
        <div className="rounded-md border border-border bg-card p-3">
          {selected ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div>
                  <div className="text-sm font-medium">{selected.name}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {selected.sleep_at}–{selected.wake_at} UTC
                    {minutesCrossMidnight(selected) ? " · continues past midnight" : ""}
                  </div>
                </div>
                <button
                  type="button"
                  className={btnGhostClassName()}
                  disabled={busy}
                  onClick={() => run(() => updateSleepSchedule(selected.schedule_id, { enabled: !selected.enabled }))}
                >
                  {selected.enabled ? "Pause" : "Enable"}
                </button>
              </div>
              <WeekTimeline schedule={selected} />
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs text-muted-foreground">Machines</div>
                <div className="flex items-center gap-2">
                  <input
                    className={inputClassName("w-64")}
                    value={machineQuery}
                    placeholder="Search name, instance, IP, environment, product"
                    onChange={(event) => setMachineQuery(event.target.value)}
                  />
                  <button type="button" className={btnGhostClassName()} onClick={() => setAddOpen(true)}>
                    Add machines
                  </button>
                </div>
              </div>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-[11px] text-muted-foreground">
                    <tr>
                      <th className="text-left font-medium py-1 pr-2">Name</th>
                      <th className="text-left font-medium py-1 pr-2">Instance ID</th>
                      <th className="text-left font-medium py-1 pr-2">Internal IP</th>
                      <th className="text-left font-medium py-1 pr-2">External IP</th>
                      <th className="text-left font-medium py-1 pr-2">Environment</th>
                      <th className="text-left font-medium py-1 pr-2">Product</th>
                      <th className="text-left font-medium py-1 pr-2">Status</th>
                      <th className="text-left font-medium py-1 pr-2">Last seen</th>
                      <th className="text-left font-medium py-1 pr-2">Next</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {visibleHosts.map((host) => (
                      <tr key={host.agent_id} className="border-t border-border">
                        <td className="py-1.5 pr-2">{hostName(host)}</td>
                        <IdentityCells host={host} />
                        <td className="py-1.5 pr-2">
                          <RowStatus host={host} nowMs={nowMs} />
                        </td>
                        <td className="py-1.5 pr-2 text-xs text-muted-foreground whitespace-nowrap">
                          {host.last_seen_at ? formatRelativeTime(host.last_seen_at) : "—"}
                        </td>
                        <td className="py-1.5 pr-2 text-xs text-muted-foreground whitespace-nowrap">{nextLabel(host)}</td>
                        <td className="py-1.5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            className={btnGhostClassName("mr-1")}
                            disabled={busy || rowKind(host) === "awake"}
                            onClick={() => run(() => wakeAgents([host.agent_id]))}
                          >
                            Disable Quiet Mode
                          </button>
                          <button
                            type="button"
                            className={btnGhostClassName()}
                            disabled={busy}
                            onClick={() =>
                              run(() => setSleepScheduleAgents(selected.schedule_id, { op: "remove", agent_ids: [host.agent_id] }))
                            }
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    ))}
                    {!selectedHosts.length ? (
                      <tr>
                        <td colSpan={10} className="py-3 text-sm text-muted-foreground">
                          No machines in these Quiet Hours.
                        </td>
                      </tr>
                    ) : null}
                    {selectedHosts.length > 0 && !visibleHosts.length ? (
                      <tr>
                        <td colSpan={10} className="py-3 text-sm text-muted-foreground">
                          No machines match this search.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div className="text-sm text-muted-foreground">Create Quiet Hours to pick Windows machines and a UTC window.</div>
          )}
        </div>
      </div>
      {scheduleOpen ? (
        <ScheduleModal
          busy={busy}
          onClose={() => setScheduleOpen(false)}
          onCreate={(body) =>
            run(async () => {
              const created = await createSleepSchedule(body);
              setScheduleOpen(false);
              setSelectedId(created.schedule_id);
            })
          }
        />
      ) : null}
      {sleepNowOpen ? (
        <SleepNowModal
          hosts={hosts}
          busy={busy}
          onClose={() => setSleepNowOpen(false)}
          onSubmit={(agentIds, preset) =>
            run(async () => {
              await createSleepNow({ agent_ids: agentIds, preset });
              setSleepNowOpen(false);
            })
          }
        />
      ) : null}
      {addOpen && selected ? (
        <AddMachinesModal
          hosts={freeHosts}
          busy={busy}
          onClose={() => setAddOpen(false)}
          onAdd={(agentIds) =>
            run(async () => {
              await setSleepScheduleAgents(selected.schedule_id, { op: "add", agent_ids: agentIds });
              setAddOpen(false);
            })
          }
        />
      ) : null}
    </div>
  );
}

function minutesCrossMidnight(row: SleepSchedule) {
  return row.wake_at < row.sleep_at;
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="rounded-md border border-border bg-card px-3 py-2">
      <div className="text-[11px] text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
    </div>
  );
}

function RowStatus({ host, nowMs }: { host: SleepBoardHost; nowMs: number }) {
  const kind = rowKind(host);
  if (kind === "sleeping" && host.sleep?.until) {
    return (
      <div>
        <StatusBadge status="sleeping" />
        <div className="text-[10px] text-muted-foreground">{formatSleepUntil(host.sleep.until, nowMs)}</div>
      </div>
    );
  }
  if (kind === "waiting") return <span className="text-[11px] text-amber-300">Waiting for job</span>;
  if (kind === "offline") return <StatusBadge status="dead" raw className="normal-case" />;
  return <span className="text-[11px] text-muted-foreground">ACTIVE</span>;
}

function WeekTimeline({ schedule }: { schedule: SleepSchedule }) {
  const segments = sleepSegments(schedule.days, schedule.sleep_at, schedule.wake_at);
  return (
    <div>
      <div className="grid grid-cols-7 gap-1 text-[10px] text-muted-foreground mb-1">
        {DAY_NUMBERS.map((day) => (
          <div key={day}>{dayLabel(day)}</div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1 h-16">
        {DAY_NUMBERS.map((day) => (
          <div key={day} className="relative rounded bg-muted/30 overflow-hidden">
            {segments
              .filter((segment) => segment.day === day)
              .map((segment) => (
                <div
                  key={`${segment.startMin}-${segment.endMin}`}
                  className="absolute left-0 right-0 bg-indigo-500/70"
                  style={{
                    top: `${(segment.startMin / 1440) * 100}%`,
                    height: `${((segment.endMin - segment.startMin) / 1440) * 100}%`,
                  }}
                />
              ))}
          </div>
        ))}
      </div>
      <div className="mt-1 text-[10px] text-muted-foreground">00:00 UTC at the top, 24:00 at the bottom.</div>
    </div>
  );
}

function ModalFrame({
  title,
  children,
  onClose,
  wide,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  return (
    <div className="fixed inset-0 z-40 bg-black/50 flex items-start justify-center p-6" onClick={onClose}>
      <div
        className={cn("w-full rounded-md border border-border bg-card p-4", wide ? "max-w-6xl" : "max-w-lg")}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-semibold">{title}</h2>
          <button type="button" className={btnGhostClassName()} onClick={onClose}>
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ScheduleModal({
  busy,
  onClose,
  onCreate,
}: {
  busy: boolean;
  onClose: () => void;
  onCreate: (body: { name: string; days: number[]; sleep_at: string; wake_at: string }) => void;
}) {
  const [name, setName] = useState("");
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [sleepAt, setSleepAt] = useState("20:00");
  const [wakeAt, setWakeAt] = useState("07:00");
  return (
    <ModalFrame title="Quiet Hours" onClose={onClose}>
      <label className="block text-xs text-muted-foreground mb-1">Name</label>
      <input className={inputClassName("w-full mb-3")} value={name} onChange={(event) => setName(event.target.value)} />
      <div className="text-xs text-muted-foreground mb-1">Repeat days (UTC)</div>
      <div className="flex flex-wrap gap-1 mb-3">
        {DAY_NUMBERS.map((day) => {
          const on = days.includes(day);
          return (
            <button
              key={day}
              type="button"
              className={cn(on ? btnPrimaryClassName() : btnGhostClassName())}
              onClick={() => setDays(on ? days.filter((item) => item !== day) : [...days, day].sort())}
            >
              {dayLabel(day)}
            </button>
          );
        })}
      </div>
      <div className="grid grid-cols-2 gap-2 mb-3">
        <label className="text-xs text-muted-foreground">
          Quiet from (UTC)
          <input className={inputClassName("w-full mt-1")} value={sleepAt} onChange={(event) => setSleepAt(event.target.value)} />
        </label>
        <label className="text-xs text-muted-foreground">
          Resume at (UTC)
          <input className={inputClassName("w-full mt-1")} value={wakeAt} onChange={(event) => setWakeAt(event.target.value)} />
        </label>
      </div>
      <p className="text-[11px] text-muted-foreground mb-3">
        Times are UTC. A running job is not interrupted. Logs, disk probes, and new jobs resume when Quiet Mode ends.
      </p>
      <button
        type="button"
        className={btnPrimaryClassName()}
        disabled={busy || !name.trim() || !days.length}
        onClick={() => onCreate({ name: name.trim(), days, sleep_at: sleepAt, wake_at: wakeAt })}
      >
        Create
      </button>
    </ModalFrame>
  );
}

function HostPicker({
  hosts,
  selected,
  onChange,
}: {
  hosts: SleepBoardHost[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const visible = hosts.filter((host) => hostMatchesQuery(host, query));
  if (!hosts.length) return <div className="text-sm text-muted-foreground mb-3">No Windows hosts.</div>;
  return (
    <div className="mb-3">
      <input
        className={inputClassName("w-full mb-2")}
        value={query}
        placeholder="Search name, instance, IP, environment, product"
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="max-h-72 overflow-auto rounded border border-border">
        <table className="w-full text-sm">
          <thead className="text-[11px] text-muted-foreground sticky top-0 bg-card">
            <tr>
              <th className="w-8" />
              <th className="text-left font-medium py-1 pr-2">Name</th>
              <th className="text-left font-medium py-1 pr-2">Instance ID</th>
              <th className="text-left font-medium py-1 pr-2">Internal IP</th>
              <th className="text-left font-medium py-1 pr-2">External IP</th>
              <th className="text-left font-medium py-1 pr-2">Environment</th>
              <th className="text-left font-medium py-1 pr-2">Product</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((host) => {
              const on = selected.includes(host.agent_id);
              return (
                <tr key={host.agent_id} className="border-t border-border">
                  <td className="py-1.5 pl-2">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() =>
                        onChange(on ? selected.filter((id) => id !== host.agent_id) : [...selected, host.agent_id])
                      }
                    />
                  </td>
                  <td className="py-1.5 pr-2">{hostName(host)}</td>
                  <IdentityCells host={host} />
                </tr>
              );
            })}
            {!visible.length ? (
              <tr>
                <td colSpan={7} className="py-3 px-2 text-sm text-muted-foreground">
                  No machines match this search.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SleepNowModal({
  hosts,
  busy,
  onClose,
  onSubmit,
}: {
  hosts: SleepBoardHost[];
  busy: boolean;
  onClose: () => void;
  onSubmit: (agentIds: string[], preset: "30m" | "1h" | "4h" | "tomorrow") => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [preset, setPreset] = useState<(typeof PRESETS)[number]["id"]>("1h");
  return (
    <ModalFrame title="Enable Quiet Mode Now" onClose={onClose} wide>
      <p className="text-[11px] text-muted-foreground mb-2">
        One-time window in UTC. Quiet Hours stay in place. If those hours are already active and end later, the host stays quiet until the later end.
      </p>
      <div className="text-xs text-muted-foreground mb-1">{selected.length} selected</div>
      <HostPicker hosts={hosts} selected={selected} onChange={setSelected} />
      <div className="flex flex-wrap gap-1 mb-3">
        {PRESETS.map((item) => (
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
      <button
        type="button"
        className={btnPrimaryClassName()}
        disabled={busy || !selected.length}
        onClick={() => onSubmit(selected, preset)}
      >
        Enable Quiet Mode Now
      </button>
    </ModalFrame>
  );
}

function AddMachinesModal({
  hosts,
  busy,
  onClose,
  onAdd,
}: {
  hosts: SleepBoardHost[];
  busy: boolean;
  onClose: () => void;
  onAdd: (agentIds: string[]) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  return (
    <ModalFrame title="Add machines" onClose={onClose} wide>
      <p className="text-[11px] text-muted-foreground mb-2">A machine can belong to one Quiet Hours rule. Linux hosts are not listed.</p>
      <HostPicker hosts={hosts} selected={selected} onChange={setSelected} />
      <button
        type="button"
        className={btnPrimaryClassName()}
        disabled={busy || !selected.length}
        onClick={() => onAdd(selected)}
      >
        Add
      </button>
    </ModalFrame>
  );
}
