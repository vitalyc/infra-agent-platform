import type { JobSnapshot } from "../api/client";
import { dualTheme } from "./statusUi";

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
  if (s === "succeeded") {
    return dualTheme(
      "bg-emerald-100 text-emerald-800 border-emerald-300",
      "dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30",
    );
  }
  if (s === "failed" || s === "timed_out" || s === "rejected" || s === "user_rejected") {
    return dualTheme(
      "bg-red-100 text-red-800 border-red-300",
      "dark:bg-red-500/15 dark:text-red-400 dark:border-red-500/30",
    );
  }
  if (s === "running" || s === "downloading") {
    return dualTheme(
      "bg-sky-100 text-sky-800 border-sky-300",
      "dark:bg-sky-500/15 dark:text-sky-400 dark:border-sky-500/30",
    );
  }
  if (s === "awaiting_user" || s === "deferred") {
    return dualTheme(
      "bg-amber-100 text-amber-900 border-amber-300",
      "dark:bg-amber-500/15 dark:text-amber-400 dark:border-amber-500/30",
    );
  }
  return dualTheme(
    "bg-slate-100 text-slate-700 border-slate-300",
    "dark:bg-white/5 dark:text-white/60 dark:border-white/10",
  );
}

/** Text color for job status in compact list rows (matches jobStatusClass badge text). */
export function jobStatusTextClass(status: string): string {
  const s = String(status || "").toLowerCase();
  if (s === "succeeded") return dualTheme("text-emerald-700", "dark:text-emerald-400");
  if (s === "failed" || s === "timed_out" || s === "rejected" || s === "user_rejected") {
    return dualTheme("text-red-700", "dark:text-red-400");
  }
  if (s === "running" || s === "downloading") return dualTheme("text-sky-700", "dark:text-sky-400");
  if (s === "awaiting_user" || s === "deferred") return dualTheme("text-amber-800", "dark:text-amber-400");
  return dualTheme("text-slate-600", "dark:text-white/60");
}

/** Dot indicator for job status in compact list rows (matches jobStatusClass badge text). */
export function jobStatusDotClass(status: string): string {
  const s = String(status || "").toLowerCase();
  if (s === "succeeded") return "bg-emerald-600 dark:bg-emerald-400";
  if (s === "failed" || s === "timed_out" || s === "rejected" || s === "user_rejected") {
    return "bg-red-600 dark:bg-red-500";
  }
  if (s === "running" || s === "downloading") return "bg-sky-600 dark:bg-sky-400";
  if (s === "awaiting_user" || s === "deferred") return "bg-amber-600 dark:bg-amber-400";
  return "bg-slate-400 dark:bg-white/40";
}
