import { useState } from "react";

import { runJobNow, type JobSnapshot } from "../api/client";
import { formatRetryCountdown } from "../lib/jobFormat";
import { cn } from "../lib/statusUi";

type RunJobNowButtonProps = {
  job: JobSnapshot;
  onRun?: () => void;
};

/**
 * Answers "could DevOps run this now?" (docs/review-2026-07.md / improvement-plan.md item 0.1):
 * a deferred job just sits at `status: "queued"` with `retry_after` in the future — this clears
 * that field via POST .../run-now so the job is re-offered on the very next assignment poll,
 * instead of the operator having to wait out (or guess) the snooze they picked.
 */
export function RunJobNowButton({ job, onRun }: RunJobNowButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick(e: React.MouseEvent) {
    e.stopPropagation();
    setBusy(true);
    setError(null);
    try {
      await runJobNow(job.job_id);
      onRun?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      <button
        type="button"
        title={`Currently ${formatRetryCountdown(job.retry_after)} — run it now instead`}
        disabled={busy}
        onClick={(e) => void handleClick(e)}
        className={cn(
          "px-2.5 py-1 text-[11px] font-mono rounded transition-colors disabled:opacity-50",
          "bg-emerald-100 text-emerald-800 border border-emerald-300 hover:bg-emerald-200",
          "dark:bg-emerald-500/15 dark:text-emerald-400 dark:border-emerald-500/30 dark:hover:bg-emerald-500/25",
        )}
      >
        {busy ? "Running…" : "Run now"}
      </button>
      {error && <span className="text-red-600 dark:text-red-400 font-mono text-[10px]">{error}</span>}
    </span>
  );
}
