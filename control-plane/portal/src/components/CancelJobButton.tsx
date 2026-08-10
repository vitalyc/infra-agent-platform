import { useState } from "react";

import { cancelJob, type JobSnapshot } from "../api/client";
import { cn, destructiveButtonClass, destructiveConfirmButtonClass } from "../lib/statusUi";
import { PortalModal } from "./ui/portalUi";

type CancelJobButtonProps = {
  job: JobSnapshot;
  onCancelled?: () => void;
};

/**
 * Operator-facing Cancel action (see docs/agent-api.md section 6c). A still-`queued` or
 * `awaiting_user` job is finalized immediately (nothing spawned yet). Anything already
 * downloading/running only gets flagged — the agent is the only party that can safely kill an
 * in-flight process, so the job stays in its current status (with `cancel_requested_at` set)
 * until it confirms.
 */
export function CancelJobButton({ job, onCancelled }: CancelJobButtonProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cancelsImmediately = job.status === "queued" || job.status === "awaiting_user";

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await cancelJob(job.job_id);
      setOpen(false);
      onCancelled?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        title="Ask this job to stop"
        onClick={(e) => {
          e.stopPropagation();
          setError(null);
          setOpen(true);
        }}
        className={cn("px-2.5 py-1 text-[11px] font-mono rounded transition-colors", destructiveButtonClass)}
      >
        Cancel
      </button>

      {open && (
        <PortalModal
          title="Cancel this job?"
          onClose={() => {
            if (!busy) setOpen(false);
          }}
          footer={
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => setOpen(false)}
                className="px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
              >
                Never mind
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void confirm()}
                className={cn(
                  "px-3 py-1.5 text-sm font-medium rounded-md transition-colors disabled:opacity-50",
                  destructiveConfirmButtonClass,
                )}
              >
                {busy ? "Cancelling…" : "Cancel job"}
              </button>
            </>
          }
        >
          <div className="space-y-3 text-sm text-muted-foreground leading-relaxed">
            {cancelsImmediately ? (
              <p>
                <span className="font-mono text-foreground">{job.job_id}</span>
                {job.status === "queued"
                  ? " hasn't been sent to the host yet, so this takes effect immediately."
                  : " is only waiting for approval — nothing has started on the host, so this takes effect immediately."}
              </p>
            ) : (
              <>
                <p>
                  <span className="font-mono text-foreground">{job.job_id}</span> is already running on the host. The
                  operator there can always postpone or reject a pending prompt, but once a step has actually
                  started, only the agent itself can safely stop it — never a UI that just claims to.
                </p>
                <p>
                  This marks the job for cancellation; it will show as <span className="font-mono">cancelling…</span>{" "}
                  until the agent confirms (usually within a few seconds).
                </p>
              </>
            )}
            {error && <p className="text-red-600 dark:text-red-400 font-mono text-xs">{error}</p>}
          </div>
        </PortalModal>
      )}
    </>
  );
}
