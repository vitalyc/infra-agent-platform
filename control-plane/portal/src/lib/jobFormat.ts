import type { JobSnapshot } from "../api/client";

const TERMINAL = new Set(["succeeded", "failed", "cancelled", "timed_out", "rejected"]);

export function jobPrimaryHost(job: JobSnapshot): string {
  const ids = job.target_agent_ids;
  if (Array.isArray(ids) && ids.length) return ids[0];
  return "—";
}

export function jobTitle(job: JobSnapshot): string {
  if (job.command_ref) return String(job.command_ref);
  if (job.package_key) return String(job.package_key);
  return job.job_id;
}

export function formatJobWhen(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString();
}

export function isJobActive(status: string): boolean {
  return !TERMINAL.has(String(status || "").toLowerCase());
}

export function jobStatusClass(status: string): string {
  const s = String(status || "").toLowerCase();
  if (s === "succeeded") return "bg-emerald-500/15 text-emerald-400 border-emerald-500/30";
  if (s === "failed" || s === "timed_out" || s === "rejected" || s === "user_rejected") {
    return "bg-red-500/15 text-red-400 border-red-500/30";
  }
  if (s === "running" || s === "downloading") return "bg-sky-500/15 text-sky-400 border-sky-500/30";
  if (s === "awaiting_user" || s === "deferred") return "bg-amber-500/15 text-amber-400 border-amber-500/30";
  return "bg-white/5 text-white/60 border-white/10";
}

/** Text color for job status in compact list rows (matches jobStatusClass badge text). */
export function jobStatusTextClass(status: string): string {
  const s = String(status || "").toLowerCase();
  if (s === "succeeded") return "text-emerald-400";
  if (s === "failed" || s === "timed_out" || s === "rejected" || s === "user_rejected") return "text-red-400";
  if (s === "running" || s === "downloading") return "text-sky-400";
  if (s === "awaiting_user" || s === "deferred") return "text-amber-400";
  return "text-white/60";
}

/** Dot indicator for job status in compact list rows (matches jobStatusClass badge text). */
export function jobStatusDotClass(status: string): string {
  const s = String(status || "").toLowerCase();
  if (s === "succeeded") return "bg-emerald-400";
  if (s === "failed" || s === "timed_out" || s === "rejected" || s === "user_rejected") return "bg-red-500";
  if (s === "running" || s === "downloading") return "bg-sky-400";
  if (s === "awaiting_user" || s === "deferred") return "bg-amber-400";
  return "bg-white/40";
}
