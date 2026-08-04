import type { JobProgress } from "../api/client";
import { formatProgressSummary, formatRateLine, formatTransferBytes, formatTransferRate, hasTransferActivity } from "../lib/jobFormat";
import { cn } from "../lib/statusUi";

/**
 * Live transfer progress for a running job.
 *
 * Large installs download for many minutes with no log output, which used to be
 * indistinguishable from a hung job. This renders the bytes actually moving.
 *
 * On a big file the percent bar itself barely moves between polls, which still LOOKS stuck —
 * so the transfer rate gets its own prominent, always-updating line with a live pulse dot.
 * That number changing (even while the percent doesn't) is the actual proof of life.
 */
export function JobProgressBar({ progress, className }: { progress: JobProgress; className?: string }) {
  const percent = progress.percent != null && Number.isFinite(progress.percent) ? progress.percent : null;
  const indeterminate = percent == null;
  const summary = formatProgressSummary(progress);
  const rateLine = formatRateLine(progress);
  const isLive = hasTransferActivity(progress);
  const stepLabel =
    progress.step_index != null && progress.steps_total != null && progress.steps_total > 1
      ? `step ${progress.step_index + 1}/${progress.steps_total}`
      : null;

  return (
    <div className={cn("space-y-1.5", className)}>
      <div className="flex items-baseline justify-between gap-2 text-[10px] font-mono">
        <span className="text-sky-400 uppercase tracking-wider">
          {progress.phase || "downloading"}
          {stepLabel ? <span className="text-muted-foreground/60 normal-case"> · {stepLabel}</span> : null}
        </span>
        <span className="text-foreground font-semibold tabular-nums">
          {percent != null ? `${percent}%` : "in progress"}
        </span>
      </div>

      <div className="h-1.5 w-full rounded-full bg-black/30 border border-white/10 overflow-hidden">
        <div
          className={cn(
            "h-full rounded-full bg-sky-500 transition-[width] duration-500 ease-out",
            indeterminate && "w-1/3 animate-pulse",
          )}
          style={percent != null ? { width: `${Math.max(1, Math.min(100, percent))}%` } : undefined}
        />
      </div>

      {/* Speed line: the reassurance that a slow-moving percent isn't a hung job. */}
      {isLive ? (
        <div className="flex items-center gap-1.5 text-[11px] font-mono">
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full shrink-0",
              rateLine ? "bg-emerald-400 animate-pulse" : "bg-amber-400/70 animate-pulse",
            )}
            title="Live transfer"
          />
          <span className={cn("font-semibold tabular-nums", rateLine ? "text-emerald-400" : "text-muted-foreground/60")}>
            {rateLine || "measuring speed…"}
          </span>
        </div>
      ) : null}

      {summary ? <div className="text-[10px] font-mono text-muted-foreground/70">{summary}</div> : null}

      {progress.current_file ? (
        <div className="text-[10px] font-mono text-muted-foreground/50 truncate">
          {progress.current_file}
          {progress.current_file_total != null && progress.current_file_total > 0 ? (
            <span className="text-muted-foreground/40">
              {" "}
              — {formatTransferBytes(progress.current_file_bytes)} / {formatTransferBytes(progress.current_file_total)}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Bar + speed, for dense list rows. */
export function JobProgressSpark({ progress }: { progress: JobProgress }) {
  const percent = progress.percent != null && Number.isFinite(progress.percent) ? progress.percent : null;
  const rate =
    progress.rate_bytes_per_sec != null && progress.rate_bytes_per_sec > 0
      ? formatTransferRate(progress.rate_bytes_per_sec)
      : null;
  return (
    // flex-1 + min-w-0 here (not just on the inner bar) is required: without it this wrapper
    // has no width of its own, sizes to its content (the rate text), and the "flex-1" bar
    // inside then has nothing to grow into — it renders but is visually a sliver.
    <div className="flex flex-1 min-w-0 items-center gap-1.5">
      <div className="h-1 flex-1 min-w-0 rounded-full bg-black/30 overflow-hidden">
        <div
          className={cn("h-full bg-sky-500/80", percent == null && "w-1/3 animate-pulse")}
          style={percent != null ? { width: `${Math.max(1, Math.min(100, percent))}%` } : undefined}
        />
      </div>
      {rate ? <span className="text-[9px] font-mono text-emerald-400/80 tabular-nums shrink-0">{rate}</span> : null}
    </div>
  );
}
