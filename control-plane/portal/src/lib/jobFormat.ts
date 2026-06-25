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
  if (s === "failed" || s === "timed_out" || s === "rejected") {
    return "bg-red-500/15 text-red-400 border-red-500/30";
  }
  if (s === "running" || s === "downloading") return "bg-sky-500/15 text-sky-400 border-sky-500/30";
  if (s === "awaiting_user") return "bg-amber-500/15 text-amber-400 border-amber-500/30";
  return "bg-white/5 text-white/60 border-white/10";
}
