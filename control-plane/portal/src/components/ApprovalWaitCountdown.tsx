import { useEffect, useState } from "react";
import type { JobSnapshot } from "../api/client";
import { formatApprovalCountdown, formatApprovalRemaining, resolveApprovalWait } from "../lib/jobFormat";
import { cn } from "../lib/statusUi";

function useNow(enabled: boolean, ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [enabled, ms]);
  return now;
}

type ApprovalWaitCountdownProps = {
  job: JobSnapshot;
  variant?: "compact" | "detail" | "badge";
  className?: string;
};

/** Live auto-accept / expire countdown while a Windows job sits in awaiting_user. */
export function ApprovalWaitCountdown({ job, variant = "compact", className }: ApprovalWaitCountdownProps) {
  const waiting = String(job.status || "") === "awaiting_user";
  const now = useNow(waiting);
  const wait = waiting ? resolveApprovalWait(job, now) : null;
  if (!wait) return null;

  const label = formatApprovalCountdown(wait, now);
  const clock = formatApprovalRemaining(wait.deadline_at, now);
  if (!label) return null;

  if (variant === "badge") {
    return (
      <span className={cn("normal-case tracking-normal font-semibold tabular-nums", className)} title={label}>
        {clock === "now" ? (wait.auto_accept ? "auto-accepting" : "timed out") : clock}
      </span>
    );
  }

  if (variant === "compact") {
    return <span className={cn("tabular-nums", className)}>{label}</span>;
  }

  return (
    <div
      className={cn(
        "rounded-md border border-amber-500/40 bg-amber-500/15 px-3 py-2 text-[12px] font-mono text-amber-950 dark:text-amber-100",
        className,
      )}
    >
      <div className="font-semibold tabular-nums text-sm">{label}</div>
      <div className="mt-0.5 text-[10px] text-amber-900/80 dark:text-amber-100/70 normal-case tracking-normal">
        {wait.auto_accept
          ? "If the host operator does not Approve / Defer / Reject, this job runs automatically."
          : "If nobody answers on the host, this job fails."}
      </div>
    </div>
  );
}
