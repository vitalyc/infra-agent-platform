import type { JobProgress, JobSnapshot } from "../api/client";
import { dualTheme } from "./statusUi";

// Must mirror the backend's actual terminal set (control-plane/src/jobProgress.js's
// JOB_TERMINAL_STATUSES) exactly — "timed_out"/"rejected" never occur as a real job.status value
// (the backend uses "failed" with a reason, and "user_rejected", respectively), and "user_rejected"
// / "deferred" were previously missing here entirely, which made isJobActive() report a genuinely
// terminal job as active (e.g. it would have shown a Cancel button on an already-deferred job).
const TERMINAL = new Set(["succeeded", "failed", "user_rejected", "cancelled", "deferred"]);

export function formatTransferBytes(bytes?: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} ${units[i]}`;
}

export function formatTransferRate(bytesPerSec?: number | null): string {
  if (bytesPerSec == null || !Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "—";
  return `${formatTransferBytes(bytesPerSec)}/s`;
}

export function formatEta(seconds?: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return "—";
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/** True when the job has a live transfer worth rendering as a bar. */
export function hasLiveProgress(job: JobSnapshot): boolean {
  const p = job.progress;
  if (!p || p.done) return false;
  if (!isJobActive(job.status)) return false;
  return p.bytes_done != null || p.files_total != null;
}

/**
 * One-line summary: "3/17 files · 812 MB / 4.1 GB".
 * Deliberately excludes rate/ETA — those get their own prominent line (formatRateLine),
 * because on a large file the percent barely moves between polls and looks stuck; the
 * speed number is what actually proves a slow transfer is alive.
 */
export function formatProgressSummary(p: JobProgress): string {
  const parts: string[] = [];
  if (p.files_total != null && p.files_total > 1) {
    parts.push(`${p.files_done ?? 0}/${p.files_total} files`);
  }
  if (p.bytes_total != null && p.bytes_total > 0) {
    parts.push(`${formatTransferBytes(p.bytes_done)} / ${formatTransferBytes(p.bytes_total)}`);
  } else if (p.bytes_done != null) {
    parts.push(formatTransferBytes(p.bytes_done));
  }
  return parts.join(" · ");
}

/**
 * Whether there is enough data to show a rate/ETA line at all (as opposed to nothing having
 * moved yet). Distinct from having a numeric rate: right after a poll the rate can still be
 * null while a transfer is genuinely running (no measurable window yet).
 */
export function hasTransferActivity(p: JobProgress): boolean {
  return (p.bytes_done ?? 0) > 0 || (p.current_file_bytes ?? 0) > 0;
}

/**
 * "11.2 MB/s · ~4m left" — or "measuring speed…" for the brief window before a rate exists.
 * This is the line meant to answer "is this actually still going?" on a large, slow-moving file.
 */
export function formatRateLine(p: JobProgress): string {
  if (p.rate_bytes_per_sec != null && p.rate_bytes_per_sec > 0) {
    const rate = formatTransferRate(p.rate_bytes_per_sec);
    return p.eta_seconds != null && p.eta_seconds > 0 ? `${rate} · ~${formatEta(p.eta_seconds)} left` : rate;
  }
  return hasTransferActivity(p) ? "measuring speed…" : "";
}

/** Human label for why a job was flagged stale. */
export function formatStaleReason(reason?: string | null): string {
  const r = String(reason || "").trim();
  if (r === "no_transfer_progress") return "no bytes transferred recently";
  if (r === "no_log_activity") return "no log output recently";
  if (r === "exceeded_timeout") return "past its timeout";
  return r || "stale";
}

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

/** Whether the Cancel action makes sense to offer at all: any non-terminal job. */
export function canCancelJob(job: JobSnapshot): boolean {
  return isJobActive(job.status);
}

/**
 * True in the gap between an operator clicking Cancel and the agent actually confirming it —
 * `cancel_requested_at` is set but the job hasn't reached a terminal state yet (a still-`queued`
 * job skips this gap entirely; it's finalized to `cancelled` synchronously).
 */
export function isCancelPending(job: JobSnapshot): boolean {
  return Boolean(job.cancel_requested_at) && isJobActive(job.status);
}

/**
 * True while a deferred job is snoozed and waiting to be re-offered to its agent. "Deferred" is
 * not a distinct terminal status any more (see control-plane's Store.deferJob) — the job sits at
 * `status: "queued"` with `retry_after` in the future, and the assignment poll simply withholds
 * it until then.
 */
export function isDeferredPending(job: JobSnapshot): boolean {
  if (job.status !== "queued" || !job.retry_after) return false;
  const ms = Date.parse(job.retry_after);
  return Number.isFinite(ms) && ms > Date.now();
}

/** Whether "Run now" makes sense to offer: same condition as isDeferredPending. */
export function canRunJobNow(job: JobSnapshot): boolean {
  return isDeferredPending(job);
}

/** "retrying in 8m" for a job snoozed by a defer; "retrying now" in the brief gap after it elapses. */
export function formatRetryCountdown(retryAfter?: string | null): string {
  if (!retryAfter) return "";
  const ms = Date.parse(retryAfter);
  if (!Number.isFinite(ms)) return "";
  const remainingMs = ms - Date.now();
  if (remainingMs <= 0) return "retrying now";
  const remainingMin = Math.ceil(remainingMs / 60_000);
  if (remainingMin < 60) return `retrying in ${remainingMin}m`;
  const h = Math.floor(remainingMin / 60);
  const m = remainingMin % 60;
  return `retrying in ${h}h${m ? ` ${m}m` : ""}`;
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
