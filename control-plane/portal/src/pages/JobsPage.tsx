import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchJob, fetchJobs, type JobSnapshot } from "../api/client";
import {
  formatJobWhen,
  isJobActive,
  jobPrimaryHost,
  jobStatusClass,
  jobTitle,
} from "../lib/jobFormat";

const POLL_MS = 15000;

function StatusBadge({ status, stale }: { status: string; stale?: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono uppercase border ${jobStatusClass(status)}`}
    >
      <span className="w-1.5 h-1.5 rounded-full bg-current opacity-80" />
      {status}
      {stale ? " · stale" : ""}
    </span>
  );
}

export function JobsPage() {
  const [jobs, setJobs] = useState<JobSnapshot[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<JobSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filterStatus, setFilterStatus] = useState("all");
  const [filterHost, setFilterHost] = useState("all");

  const load = useCallback(async () => {
    try {
      const data = await fetchJobs(100);
      setJobs(data.jobs || []);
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

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    fetchJob(selectedId)
      .then((d) => {
        if (!cancelled) setDetail(d.job);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const hostOptions = useMemo(() => {
    const hosts = new Set<string>();
    for (const j of jobs) {
      for (const id of j.target_agent_ids || []) hosts.add(id);
    }
    return Array.from(hosts).sort();
  }, [jobs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return jobs.filter((j) => {
      if (filterStatus !== "all" && j.status !== filterStatus) return false;
      if (filterHost !== "all" && !(j.target_agent_ids || []).includes(filterHost)) return false;
      if (!q) return true;
      const hay = [j.job_id, j.command_ref, j.package_key, jobPrimaryHost(j), ...(j.target_agent_ids || [])]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [jobs, search, filterStatus, filterHost]);

  const summary = useMemo(() => {
    const succeeded = jobs.filter((j) => j.status === "succeeded").length;
    const failed = jobs.filter((j) => ["failed", "timed_out", "rejected"].includes(j.status)).length;
    const active = jobs.filter((j) => isJobActive(j.status)).length;
    return { total: jobs.length, succeeded, failed, active };
  }, [jobs]);

  useEffect(() => {
    if (!selectedId && filtered.length) setSelectedId(filtered[0].job_id);
    if (selectedId && filtered.length && !filtered.some((j) => j.job_id === selectedId)) {
      setSelectedId(filtered[0]?.job_id ?? null);
    }
  }, [filtered, selectedId]);

  const panelJob = detail && detail.job_id === selectedId ? detail : filtered.find((j) => j.job_id === selectedId) || null;

  return (
    <div className="space-y-4 h-[calc(100vh-5rem)] flex flex-col">
      <div>
        <h1 className="text-lg font-semibold">Jobs</h1>
        <p className="text-sm text-white/50">Package command runs · refresh {POLL_MS / 1000}s</p>
      </div>

      <div className="flex gap-3 flex-wrap">
        {[
          { label: "Total", value: summary.total, color: "text-white" },
          { label: "Active", value: summary.active, color: "text-sky-400" },
          { label: "Succeeded", value: summary.succeeded, color: "text-emerald-400" },
          { label: "Failed", value: summary.failed, color: "text-red-400" },
        ].map(({ label, value, color }) => (
          <div key={label} className="flex items-center gap-1.5 bg-white/5 border border-white/10 rounded-md px-3 py-1.5">
            <span className="text-xs text-white/50">{label}</span>
            <span className={`text-sm font-semibold font-mono ${color}`}>{value}</span>
          </div>
        ))}
      </div>

      {error && <div className="text-red-400 text-sm">{error}</div>}

      <div className="flex flex-1 min-h-0 rounded-lg border border-white/10 overflow-hidden bg-[#0a0e14]">
        <aside className="w-80 shrink-0 flex flex-col border-r border-white/10">
          <div className="p-3 border-b border-white/10 space-y-2">
            <input
              className="w-full px-3 py-1.5 text-xs rounded bg-black/30 border border-white/10"
              placeholder="Search jobs…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="flex gap-2">
              <select
                className="flex-1 px-2 py-1.5 text-xs rounded bg-black/30 border border-white/10"
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
              >
                <option value="all">All statuses</option>
                <option value="queued">Queued</option>
                <option value="awaiting_user">Awaiting user</option>
                <option value="downloading">Downloading</option>
                <option value="running">Running</option>
                <option value="succeeded">Succeeded</option>
                <option value="failed">Failed</option>
                <option value="cancelled">Cancelled</option>
              </select>
              <select
                className="flex-1 px-2 py-1.5 text-xs rounded bg-black/30 border border-white/10"
                value={filterHost}
                onChange={(e) => setFilterHost(e.target.value)}
              >
                <option value="all">All hosts</option>
                {hostOptions.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>
            <div className="text-[10px] font-mono text-white/40">{filtered.length} runs</div>
          </div>
          <div className="flex-1 overflow-y-auto">
            {filtered.map((job) => {
              const active = selectedId === job.job_id;
              return (
                <button
                  key={job.job_id}
                  type="button"
                  onClick={() => setSelectedId(job.job_id)}
                  className={`w-full text-left px-3 py-2.5 border-b border-white/5 hover:bg-white/5 transition-colors ${
                    active ? "bg-sky-500/10 border-l-2 border-l-sky-500" : ""
                  }`}
                >
                  <div className="text-xs font-semibold font-mono text-white truncate">{jobTitle(job)}</div>
                  <div className="text-[10px] font-mono text-white/40 mt-0.5 truncate">
                    {job.job_id} · {job.status}
                    {job.stale ? " · stale" : ""}
                  </div>
                  <div className="text-[10px] font-mono text-cyan-500/70 truncate mt-0.5">{jobPrimaryHost(job)}</div>
                </button>
              );
            })}
            {filtered.length === 0 && (
              <div className="p-6 text-center text-xs text-white/40">No jobs match filters</div>
            )}
          </div>
        </aside>

        <main className="flex-1 flex flex-col min-w-0">
          {!panelJob ? (
            <div className="flex-1 flex items-center justify-center text-sm text-white/40">Select a job</div>
          ) : (
            <>
              <div className="p-4 border-b border-white/10 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-semibold font-mono">{jobTitle(panelJob)}</h2>
                  <StatusBadge status={panelJob.status} stale={panelJob.stale} />
                </div>
                <div className="text-xs font-mono text-white/50 space-y-1">
                  <div>
                    <span className="text-white/30">ID</span> {panelJob.job_id}
                  </div>
                  <div>
                    <span className="text-white/30">Hosts</span> {(panelJob.target_agent_ids || []).join(", ") || "—"}
                  </div>
                  <div>
                    <span className="text-white/30">Package</span>{" "}
                    {[panelJob.package_key, panelJob.package_version].filter(Boolean).join("@") || "—"}
                  </div>
                  <div>
                    <span className="text-white/30">Entry</span> {panelJob.entry?.relative_path || "—"}
                  </div>
                  <div>
                    <span className="text-white/30">Created</span> {formatJobWhen(panelJob.created_at)}
                    <span className="text-white/20 mx-2">·</span>
                    <span className="text-white/30">Updated</span> {formatJobWhen(panelJob.updated_at)}
                  </div>
                  {panelJob.stale && panelJob.stale_reason && (
                    <div className="text-amber-400">Stale: {panelJob.stale_reason}</div>
                  )}
                </div>
              </div>
              <div className="flex-1 overflow-auto p-4">
                <div className="text-[10px] uppercase tracking-widest text-white/40 mb-2">Console log</div>
                <pre className="text-xs font-mono text-white/80 whitespace-pre-wrap break-words bg-black/30 border border-white/10 rounded p-3 min-h-[200px]">
                  {panelJob.log_text?.trim() ? panelJob.log_text : "(no log output yet)"}
                </pre>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
