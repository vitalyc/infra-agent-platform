import { useState } from "react";

import { deleteAgent } from "../api/client";
import { cn } from "../lib/statusUi";
import { PortalModal } from "./ui/portalUi";

type InvalidateHostButtonProps = {
  agentId: string;
  displayName?: string | null;
  variant?: "row" | "panel";
  onInvalidated?: () => void;
};

export function InvalidateHostButton({
  agentId,
  displayName,
  variant = "row",
  onInvalidated,
}: InvalidateHostButtonProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const label = displayName || agentId;

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await deleteAgent(agentId);
      setOpen(false);
      onInvalidated?.();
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
        title="Remove host record and all services from control-plane"
        onClick={(e) => {
          e.stopPropagation();
          setError(null);
          setOpen(true);
        }}
        className={cn(
          variant === "panel"
            ? "px-2.5 py-1 text-[11px] font-mono bg-red-950/40 border border-red-800/40 rounded text-red-400 hover:bg-red-950/60 transition-colors"
            : "px-2 py-0.5 text-[10px] font-mono border border-red-800/40 text-red-400 rounded hover:bg-red-950/40 transition-colors whitespace-nowrap",
        )}
      >
        Invalidate
      </button>

      {open && (
        <PortalModal
          title="Invalidate host?"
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
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void confirm()}
                className="px-3 py-1.5 text-sm font-medium rounded-md bg-red-950/60 border border-red-800/50 text-red-300 hover:bg-red-950/80 transition-colors disabled:opacity-50"
              >
                {busy ? "Invalidating…" : "Invalidate"}
              </button>
            </>
          }
        >
          <div className="space-y-3 text-sm text-muted-foreground leading-relaxed">
            <p>
              This clears the control-plane record for <span className="font-mono text-foreground">{label}</span> (
              <span className="font-mono text-foreground">{agentId}</span>) and removes all services registered on it.
            </p>
            <p>
              If the agent is still running, it will re-enroll on the next heartbeat and the host will reappear with
              fresh data.
            </p>
            <p>If the host is gone or unreachable, it will disappear from this list.</p>
            {error && <p className="text-red-400 font-mono text-xs">{error}</p>}
          </div>
        </PortalModal>
      )}
    </>
  );
}
