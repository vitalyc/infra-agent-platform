import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  fetchHostDetail,
  fetchHostJobs,
  fetchHostServices,
  fetchJob,
  fetchSleepBoard,
  wakeAgents,
  type HostDetail,
  type HostListItem,
  type JobSnapshot,
  type ServiceListItem,
  type SleepBoard,
  type SleepSchedule,
} from "../api/client";
import { HostInfoModal } from "./HostInfoModal";
import { LogTextActions } from "./LogTextActions";
import { InvalidateHostButton } from "./InvalidateHostButton";
import { CancelJobButton } from "./CancelJobButton";
import { ApprovalWaitCountdown } from "./ApprovalWaitCountdown";
import { ServiceInstanceTable } from "./ServiceInstanceTable";
import { ActionMenu, type ActionMenuItem } from "./ActionMenu";
import {
  canCancelJob,
  formatJobWhen,
  isCancelPending,
  jobStatusClass,
  jobStatusDotClass,
  jobStatusTextClass,
  jobTitle,
} from "../lib/jobFormat";
import { formatRelativeTime } from "../lib/hostUi";
import { dayLabel, formatHmUtc, formatSleepUntil, sleepSegments } from "../lib/sleepTime";
import { queueRestartHostJob } from "../lib/packageJob";
import { cn } from "../lib/statusUi";
import { buildPortalHostLogsUrl } from "../lib/logsUrl";

const HOST_JOB_POLL_MS = 8000;

function scriptMakerUrl(agentId: string) {
  return `/injecto/install?agent_id=${encodeURIComponent(agentId)}`;
}

function HostJobHistory({
  jobs,
  initialJobId,
  onJobCancelled,
}: {
  jobs: JobSnapshot[];
  initialJobId?: string | null;
  onJobCancelled?: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(initialJobId ?? jobs[0]?.job_id ?? null);
  const [detail, setDetail] = useState<JobSnapshot | null>(null);

  useEffect(() => {
    if (initialJobId && jobs.some((j) => j.job_id === initialJobId)) {
      setSelectedId(initialJobId);
    }
  }, [initialJobId, jobs]);

  useEffect(() => {
    if (selectedId && jobs.some((j) => j.job_id === selectedId)) return;
    setSelectedId(jobs[0]?.job_id ?? null);
  }, [jobs, selectedId]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    const run = () => {
      fetchJob(selectedId)
        .then((d) => {
          if (!cancelled) setDetail(d.job);
        })
        .catch(() => {
          if (!cancelled) setDetail(jobs.find((j) => j.job_id === selectedId) ?? null);
        });
    };
    run();
    const timer = window.setInterval(run, HOST_JOB_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [selectedId, jobs]);

  const listJob = jobs.find((j) => j.job_id === selectedId) ?? null;
  const active =
    detail?.job_id === selectedId && listJob
      ? { ...listJob, ...detail }
      : detail?.job_id === selectedId
        ? detail
        : listJob;

  return (
    <div className="flex gap-3 min-w-0" style={{ minHeight: 260 }}>
      <div className="w-56 shrink-0 rounded-md border border-border/50 overflow-y-auto bg-muted/30 max-h-72">
        {jobs.map((job) => {
          const isActive = selectedId === job.job_id;
          return (
            <button
              key={job.job_id}
              type="button"
              onClick={() => setSelectedId(job.job_id)}
              className={cn(
                "w-full text-left px-3 py-2.5 border-b border-border/30 transition-all hover:bg-white/5 relative",
                isActive && "bg-primary/10 border-l-2 border-l-primary",
              )}
            >
              <div className="flex items-center gap-1.5 mb-0.5">
                <span className={cn("w-2 h-2 rounded-full shrink-0", jobStatusDotClass(job.status))} />
                <span className={cn("text-[11px] font-semibold font-mono truncate", isActive ? "text-primary" : "text-foreground")}>
                  {jobTitle(job)}
                </span>
              </div>
              <div className="pl-3.5 text-[10px] font-mono text-muted-foreground/50 flex gap-1.5">
                <span>{job.job_id}</span>
                <span>·</span>
                <span className={jobStatusTextClass(job.status)}>{job.status}</span>
              </div>
              {job.status === "awaiting_user" ? (
                <div className="pl-3.5 text-[10px] font-mono text-amber-600 dark:text-amber-400">
                  <ApprovalWaitCountdown job={job} />
                </div>
              ) : null}
              <div className="pl-3.5 text-[10px] font-mono text-muted-foreground/40">
                {formatJobWhen(job.updated_at || job.created_at)}
              </div>
            </button>
          );
        })}
      </div>

      <div className="flex-1 min-w-0 rounded-md border border-border/50 overflow-hidden bg-muted/20 flex flex-col max-h-72">
        {active ? (
          <>
            <div className="px-3 py-2 border-b border-border/40 shrink-0">
              <div className="flex items-start justify-between gap-2">
                <div className="text-[11px] font-mono font-semibold text-foreground min-w-0">{jobTitle(active)}</div>
                {canCancelJob(active) && (
                  <div className="shrink-0">
                    <CancelJobButton job={active} onCancelled={onJobCancelled} />
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 mt-0.5 text-[10px] font-mono text-muted-foreground/60 flex-wrap">
                <span className={cn("inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded border uppercase", jobStatusClass(active.status))}>
                  {active.status}
                  {active.status === "awaiting_user" ? <ApprovalWaitCountdown job={active} variant="badge" /> : null}
                </span>
                <span>·</span>
                <span>{active.job_id}</span>
                <span>·</span>
                <span>{formatJobWhen(active.updated_at || active.created_at)}</span>
                {isCancelPending(active) ? (
                  <span className="text-amber-600 dark:text-amber-400 animate-pulse">· cancelling…</span>
                ) : null}
              </div>
              {active.status === "awaiting_user" ? (
                <ApprovalWaitCountdown job={active} variant="detail" className="mt-2" />
              ) : null}
            </div>
            <div className="relative flex-1 min-h-0 min-w-0">
              <LogTextActions
                className="absolute top-1.5 right-1.5 z-10"
                text={active.log_text?.trim() || ""}
                filename={`${active.job_id}-${jobTitle(active)}.log`.replace(/[^\w.-]+/g, "_")}
              />
              <pre className="h-full overflow-y-auto overflow-x-hidden p-3 pr-10 font-mono text-[10px] leading-relaxed text-muted-foreground/80 whitespace-pre-wrap break-all m-0 min-w-0">
                {active.log_text?.trim() || "No log output for this job."}
              </pre>
            </div>
          </>
        ) : (
          <div className="p-3 text-xs text-muted-foreground/40 font-mono">Select a job</div>
        )}
      </div>
    </div>
  );
}

type ExpandedHostPanelProps = {
  host: HostListItem;
  defaultTab: "services" | "jobs";
  focusJobId?: string | null;
  onOpenPackageJob?: () => void;
  onRestartHostQueued?: (jobId: string) => void;
  onInvalidated?: () => void;
};

export function ExpandedHostPanel({
  host,
  defaultTab,
  focusJobId,
  onOpenPackageJob,
  onRestartHostQueued,
  onInvalidated,
}: ExpandedHostPanelProps) {
  const navigate = useNavigate();
  const [tab, setTab] = useState<"services" | "jobs" | "injecto" | "sleep">(defaultTab === "jobs" ? "jobs" : "services");
  const [services, setServices] = useState<ServiceListItem[] | null>(null);
  const [jobs, setJobs] = useState<JobSnapshot[] | null>(null);
  const [detail, setDetail] = useState<HostDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [invalidateOpen, setInvalidateOpen] = useState(false);
  const [hostInfoOpen, setHostInfoOpen] = useState(false);

  const agentId = host.agent_id;
  const hostname = host.display_hostname || host.agent_id;
  const hostPlatform = String(host.commands_platform || host.os_family || "").trim();

  const reloadServices = useCallback(() => {
    fetchHostServices(agentId)
      .then((svc) => {
        setServices(svc.services);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [agentId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [svc, jobResp, hostDetail] = await Promise.all([
          fetchHostServices(agentId),
          fetchHostJobs(agentId),
          fetchHostDetail(agentId).catch(() => null),
        ]);
        if (!cancelled) {
          setServices(svc.services);
          setJobs(jobResp.jobs);
          setDetail(hostDetail);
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

  const injectoSummary = detail?.injecto || host.injecto || null;
  const injectoFacts =
    detail?.host_facts && typeof detail.host_facts.injecto === "object" && detail.host_facts.injecto
      ? (detail.host_facts.injecto as Record<string, unknown>)
      : null;
  const showInjectoTab = Boolean(injectoSummary?.present || injectoSummary?.injecto_version || injectoFacts);

  const serviceCount = services?.length ?? 0;
  const jobCount = jobs?.length ?? 0;
  const hasFailedJobs = jobs?.some((j) => ["failed", "timed_out", "rejected"].includes(j.status)) ?? false;

  const reloadJobs = useCallback(() => {
    fetchHostJobs(agentId)
      .then((jobResp) => {
        setJobs(jobResp.jobs);
        setError(null);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [agentId]);

  useEffect(() => {
    if (!focusJobId) return;
    setTab("jobs");
    reloadJobs();
  }, [focusJobId, reloadJobs]);

  useEffect(() => {
    if (tab !== "services") return;
    reloadServices();
    const timer = window.setInterval(reloadServices, HOST_JOB_POLL_MS);
    return () => window.clearInterval(timer);
  }, [tab, reloadServices]);

  useEffect(() => {
    if (tab !== "jobs") return;
    reloadJobs();
    const timer = window.setInterval(reloadJobs, HOST_JOB_POLL_MS);
    return () => window.clearInterval(timer);
  }, [tab, reloadJobs]);

  async function handleRestartHost() {
    const platformHint = hostPlatform || host.os_family || "unknown OS";
    const ok = window.confirm(
      `Restart host ${hostname} (${agentId}, ${platformHint})?\n\n` +
        "On Windows the local user must approve in agent-ui (Defer postpones, Reject cancels). " +
        "The machine reboots about 60 seconds after they approve.",
    );
    if (!ok) return;
    setRestarting(true);
    setError(null);
    try {
      // requireUserApproval defaults to true on Windows inside queueRestartHostJob
      const jobId = await queueRestartHostJob({ agentId, hostPlatform });
      setTab("jobs");
      reloadJobs();
      if (jobId) onRestartHostQueued?.(jobId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRestarting(false);
    }
  }

  const hostMenuItems: ActionMenuItem[] = [
    {
      label: "Deploy Package",
      disabled: !onOpenPackageJob,
      title: onOpenPackageJob ? "Queue a command package for this host OS" : undefined,
      onClick: () => onOpenPackageJob?.(),
    },
    {
      label: "Script Maker",
      title: "Open Script Maker with this host selected",
      onClick: () => navigate(scriptMakerUrl(agentId)),
    },
    {
      label: restarting ? "Restarting…" : "Restart Host",
      danger: true,
      disabled: restarting,
      title: "Queue restart-host package",
      onClick: () => void handleRestartHost(),
    },
    {
      label: "Invalidate",
      danger: true,
      title: "Remove host record and all services from control-plane",
      onClick: () => setInvalidateOpen(true),
    },
  ];

  return (
    <div className="bg-card border-t border-border/30">
      <div className="flex items-center justify-between gap-3 px-4 pt-3 pb-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          <span className="text-xs font-mono text-primary">{agentId}</span>
          <span className="text-[10px] text-muted-foreground/40">({hostname})</span>
          {host.os_family && (
            <span className="text-[10px] font-mono text-muted-foreground/50 border border-border/40 rounded px-1.5 py-0.5">
              {host.os_family}
            </span>
          )}
          {host.agent_version && (
            <span className="text-[10px] font-mono text-muted-foreground/50">
              agent {host.agent_version}
            </span>
          )}
          {host.last_seen_at && (
            <span className="text-[10px] font-mono text-muted-foreground/40">
              seen {formatRelativeTime(host.last_seen_at)}
            </span>
          )}

          <div className="flex items-center ml-1 border border-border/50 rounded-md overflow-hidden text-[11px] font-mono shrink-0">
            <button
              type="button"
              onClick={() => setTab("services")}
              className={cn(
                "px-2.5 py-1 transition-colors",
                tab === "services" ? "bg-primary/20 text-primary" : "text-muted-foreground hover:text-foreground",
              )}
            >
              Services
              {serviceCount > 0 && <span className="ml-1 opacity-60">({serviceCount})</span>}
            </button>
            <button
              type="button"
              onClick={() => setTab("jobs")}
              className={cn(
                "px-2.5 py-1 border-l border-border/50 transition-colors",
                tab === "jobs" ? "bg-primary/20 text-primary" : "text-muted-foreground hover:text-foreground",
              )}
            >
              Job History
              {jobCount > 0 && <span className="ml-1 opacity-60">({jobCount})</span>}
              {hasFailedJobs && <span className="ml-1 text-red-400">●</span>}
            </button>
            {showInjectoTab && (
              <button
                type="button"
                onClick={() => setTab("injecto")}
                className={cn(
                  "px-2.5 py-1 border-l border-border/50 transition-colors",
                  tab === "injecto" ? "bg-primary/20 text-primary" : "text-muted-foreground hover:text-foreground",
                )}
              >
                Injecto
                {injectoSummary?.injecto_version ? (
                  <span className="ml-1 opacity-60 truncate max-w-[8rem] inline-block align-bottom">
                    {injectoSummary.injecto_version}
                  </span>
                ) : null}
              </button>
            )}
            <button
              type="button"
              onClick={() => setTab("sleep")}
              className={cn(
                "px-2.5 py-1 border-l border-border/50 transition-colors",
                tab === "sleep" ? "bg-primary/20 text-primary" : "text-muted-foreground hover:text-foreground",
              )}
            >
              Sleep
              {host.agent_status === "sleeping" ? <span className="ml-1 text-indigo-300">●</span> : null}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <Link
            to={buildPortalHostLogsUrl(agentId)}
            className="px-2.5 py-1 text-[11px] font-mono bg-muted/40 border border-border rounded hover:bg-muted/60 transition-colors text-muted-foreground hover:text-foreground no-underline"
          >
            View Logs
          </Link>
          <button
            type="button"
            onClick={() => setHostInfoOpen(true)}
            className="px-2.5 py-1 text-[11px] font-mono bg-muted/40 border border-border rounded hover:bg-muted/60 transition-colors text-muted-foreground hover:text-foreground"
          >
            View Host Info
          </button>
          <ActionMenu items={hostMenuItems} />
          <InvalidateHostButton
            agentId={agentId}
            displayName={hostname}
            hideTrigger
            open={invalidateOpen}
            onOpenChange={setInvalidateOpen}
            onInvalidated={onInvalidated}
          />
        </div>
      </div>

      <div className="px-4 pb-3 min-w-0 overflow-x-hidden">
        {error && <div className="text-sm text-red-400 mb-2">{error}</div>}

        {tab === "services" && (
          <>
            {services === null && <div className="text-xs text-muted-foreground/40 font-mono py-3">Loading…</div>}
            {services && services.length === 0 && (
              <div className="text-xs text-muted-foreground/40 font-mono py-3">No services registered on this host.</div>
            )}
            {services && services.length > 0 && (
              <ServiceInstanceTable
                rows={services}
                hideHost
                embedded
                emptyMessage="No services on this host."
                onServiceChanged={reloadServices}
              />
            )}
          </>
        )}

        {tab === "jobs" && (
          <>
            {jobs === null && <div className="text-xs text-muted-foreground/40 font-mono py-3">Loading…</div>}
            {jobs && jobs.length === 0 && (
              <div className="text-xs text-muted-foreground/40 font-mono py-3">No deployment jobs found for this host.</div>
            )}
            {jobs && jobs.length > 0 && (
              <HostJobHistory jobs={jobs} initialJobId={focusJobId} onJobCancelled={reloadJobs} />
            )}
          </>
        )}

        {tab === "injecto" && <InjectoHostPanel summary={injectoSummary} facts={injectoFacts} />}

        {tab === "sleep" && <HostSleepPanel agentId={agentId} host={host} />}
      </div>
      {hostInfoOpen ? <HostInfoModal host={host} detail={detail} onClose={() => setHostInfoOpen(false)} /> : null}
    </div>
  );
}

function HostSleepPanel({ agentId, host }: { agentId: string; host: HostListItem }) {
  const windows = host.os_family === "windows" || host.commands_platform === "win";
  const [board, setBoard] = useState<SleepBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [waking, setWaking] = useState(false);

  const load = useCallback(() => {
    fetchSleepBoard()
      .then((next) => {
        setBoard(next);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  useEffect(() => {
    if (!windows) return;
    load();
    const poll = window.setInterval(load, HOST_JOB_POLL_MS);
    const clock = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(clock);
    };
  }, [windows, load]);

  if (!windows) {
    return <div className="text-xs text-muted-foreground/60 font-mono py-3">Sleep applies only to Windows hosts.</div>;
  }
  if (error) return <div className="text-sm text-red-400 py-3">{error}</div>;
  if (!board) return <div className="text-xs text-muted-foreground/40 font-mono py-3">Loading…</div>;

  const row = board.hosts.find((item) => item.agent_id === agentId) || null;
  const schedule = row?.schedule_id ? board.schedules.find((item) => item.schedule_id === row.schedule_id) || null : null;
  const sleep = row?.sleep || host.sleep || null;
  const sleeping = row?.agent_status === "sleeping" || host.agent_status === "sleeping";

  async function wake() {
    setWaking(true);
    try {
      await wakeAgents([agentId]);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setWaking(false);
    }
  }

  return (
    <div className="rounded-md border border-border/40 bg-muted/20 p-3 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-[10px] font-mono uppercase tracking-wide text-muted-foreground/50">Now</div>
          {sleeping && sleep?.until ? (
            <div className="text-xs font-mono text-foreground">{formatSleepUntil(sleep.until, nowMs)}</div>
          ) : sleep?.deferred_reason === "in_flight_job" ? (
            <div className="text-xs text-amber-300">Waiting for the current job, then this host sleeps.</div>
          ) : sleep?.status === "scheduled" && sleep.starts_at ? (
            <div className="text-xs font-mono text-foreground">Sleeps {formatHmUtc(sleep.starts_at)}</div>
          ) : (
            <div className="text-xs text-muted-foreground">Awake</div>
          )}
          {row?.next_event ? (
            <div className="text-[11px] text-muted-foreground mt-0.5">
              {row.next_event.kind === "wake" ? "Wakes" : "Sleeps"} {formatHmUtc(row.next_event.at)}
            </div>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          {sleeping ? (
            <button
              type="button"
              disabled={waking}
              onClick={() => void wake()}
              className="px-2.5 py-1 text-[11px] font-mono border border-border rounded hover:bg-muted/60 text-muted-foreground hover:text-foreground disabled:opacity-50"
            >
              {waking ? "Waking…" : "Wake"}
            </button>
          ) : null}
          <Link
            to="/sleep"
            className="px-2.5 py-1 text-[11px] font-mono border border-border rounded hover:bg-muted/60 text-muted-foreground hover:text-foreground no-underline"
          >
            Edit on Sleep page
          </Link>
        </div>
      </div>
      {schedule ? (
        <HostScheduleSummary schedule={schedule} />
      ) : (
        <div className="text-xs text-muted-foreground">No weekly rule for this host.</div>
      )}
    </div>
  );
}

function HostScheduleSummary({ schedule }: { schedule: SleepSchedule }) {
  const segments = sleepSegments(schedule.days, schedule.sleep_at, schedule.wake_at);
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="text-sm font-medium text-foreground">{schedule.name}</div>
        <span className="text-[10px] font-mono text-muted-foreground">
          {schedule.enabled ? "enabled" : "paused"} · {schedule.sleep_at}–{schedule.wake_at} UTC
        </span>
      </div>
      <div className="mt-1 flex flex-wrap gap-1">
        {[1, 2, 3, 4, 5, 6, 7].map((day) => (
          <span
            key={day}
            className={cn(
              "text-[10px] px-1 rounded",
              schedule.days.includes(day) ? "bg-indigo-500/20 text-indigo-200" : "text-muted-foreground/40",
            )}
          >
            {dayLabel(day)}
          </span>
        ))}
      </div>
      <div className="mt-2 grid grid-cols-7 gap-1 h-10">
        {[1, 2, 3, 4, 5, 6, 7].map((day) => (
          <div key={day} className="relative rounded bg-muted/40 overflow-hidden">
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
      <div className="mt-1 text-[10px] text-muted-foreground">00:00 UTC at the top. A window past midnight continues on the next day.</div>
    </div>
  );
}

function InjectoHostPanel({
  summary,
  facts,
}: {
  summary: HostListItem["injecto"] | null;
  facts: Record<string, unknown> | null;
}) {
  const gpus = Array.isArray(facts?.nvidia_gpus) ? (facts?.nvidia_gpus as string[]) : [];
  const rows: { label: string; value: string }[] = [
    { label: "Injecto version", value: String(summary?.injecto_version || facts?.injecto_version || "—") },
    { label: "MediaLook", value: String(summary?.medialook_version || facts?.medialook_version || "—") },
    { label: "ML plugin", value: String(summary?.medialook_plugin || facts?.medialook_plugin || "—") },
    { label: "Bluefish mode", value: String(summary?.bluefish_mode || facts?.bluefish_mode || "—") },
    { label: "Bluefish driver", value: String(summary?.bluefish_version || facts?.bluefish_version || "—") },
    {
      label: "NVIDIA",
      value: gpus.length ? gpus.join(" · ") : summary?.nvidia_gpu_count ? `${summary.nvidia_gpu_count} GPU(s)` : "—",
    },
    { label: "Collected", value: String(summary?.collected_at || facts?.collected_at || "—") },
  ];
  return (
    <div className="rounded-md border border-border/40 bg-muted/20 p-3 grid gap-2 sm:grid-cols-2">
      {rows.map((r) => (
        <div key={r.label} className="min-w-0">
          <div className="text-[10px] font-mono uppercase tracking-wide text-muted-foreground/50">{r.label}</div>
          <div className="text-xs font-mono text-foreground break-words">{r.value}</div>
        </div>
      ))}
    </div>
  );
}
