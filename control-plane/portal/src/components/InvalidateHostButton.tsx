import { useState } from "react";

import { deleteAgent } from "../api/client";
import {
  cn,
  destructiveButtonClass,
  destructiveButtonDisabledClass,
  destructiveConfirmButtonClass,
} from "../lib/statusUi";
import { PortalModal } from "./ui/portalUi";

type InvalidateHostButtonProps = {
  agentId: string;
  displayName?: string | null;
  variant?: "row" | "panel";
  onInvalidated?: () => void;
  /** Hide the trigger button (use with controlled open from a parent menu). */
  hideTrigger?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export function InvalidateHostButton({
  agentId,
  displayName,
  variant = "row",
  onInvalidated,
  hideTrigger = false,
  open: controlledOpen,
  onOpenChange,
}: InvalidateHostButtonProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;

  function setOpen(next: boolean) {
    if (!isControlled) setUncontrolledOpen(next);
    onOpenChange?.(next);
  }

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
      {!hideTrigger && (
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
              ? cn("px-2.5 py-1 text-[11px] font-mono rounded transition-colors", destructiveButtonClass)
              : cn(
                  "px-2 py-0.5 text-[10px] font-mono rounded transition-colors whitespace-nowrap",
                  destructiveButtonClass,
                ),
          )}
        >
          Invalidate
        </button>
      )}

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
                className={cn(
                  "px-3 py-1.5 text-sm font-medium rounded-md transition-colors disabled:opacity-50",
                  destructiveConfirmButtonClass,
                )}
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
            {error && <p className="text-red-600 dark:text-red-400 font-mono text-xs">{error}</p>}
          </div>
        </PortalModal>
      )}
    </>
  );
}

export type InvalidateHostsTarget = {
  agentId: string;
  displayName?: string | null;
};

type InvalidateSelectedHostsButtonProps = {
  hosts: InvalidateHostsTarget[];
  onInvalidated?: (agentIds: string[]) => void;
  hideTrigger?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

/** Toolbar action: invalidate every currently selected host (same DELETE as single-host Invalidate). */
export function InvalidateSelectedHostsButton({
  hosts,
  onInvalidated,
  hideTrigger = false,
  open: controlledOpen,
  onOpenChange,
}: InvalidateSelectedHostsButtonProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;
  function setOpen(next: boolean) {
    if (!isControlled) setUncontrolledOpen(next);
    onOpenChange?.(next);
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  const count = hosts.length;
  const disabled = count === 0;

  async function confirm() {
    if (!hosts.length) return;
    setBusy(true);
    setError(null);
    setProgress({ done: 0, total: hosts.length });
    const succeeded: string[] = [];
    const failures: string[] = [];
    try {
      for (let i = 0; i < hosts.length; i++) {
        const h = hosts[i];
        try {
          await deleteAgent(h.agentId);
          succeeded.push(h.agentId);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          failures.push(`${h.displayName || h.agentId}: ${msg}`);
        }
        setProgress({ done: i + 1, total: hosts.length });
      }
      if (succeeded.length) onInvalidated?.(succeeded);
      if (failures.length) {
        setError(
          `Invalidated ${succeeded.length}/${hosts.length}. Failed:\n${failures.slice(0, 8).join("\n")}` +
            (failures.length > 8 ? `\n…and ${failures.length - 8} more` : ""),
        );
      } else {
        setOpen(false);
      }
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  return (
    <>
      {!hideTrigger && (
        <button
          type="button"
          disabled={disabled}
          title={
            disabled
              ? "Select hosts to invalidate"
              : `Invalidate ${count} selected host(s) — clears control-plane records`
          }
          onClick={(e) => {
            e.stopPropagation();
            setError(null);
            setOpen(true);
          }}
          className={cn(
            "flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border transition-all",
            disabled ? destructiveButtonDisabledClass : destructiveButtonClass,
          )}
        >
          Invalidate selected
        </button>
      )}

      {open && (
        <PortalModal
          title={`Invalidate ${count} host${count === 1 ? "" : "s"}?`}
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
                disabled={busy || count === 0}
                onClick={() => void confirm()}
                className={cn(
                  "px-3 py-1.5 text-sm font-medium rounded-md transition-colors disabled:opacity-50",
                  destructiveConfirmButtonClass,
                )}
              >
                {busy
                  ? progress
                    ? `Invalidating… ${progress.done}/${progress.total}`
                    : "Invalidating…"
                  : `Invalidate ${count}`}
              </button>
            </>
          }
        >
          <div className="space-y-3 text-sm text-muted-foreground leading-relaxed">
            <p>
              This clears control-plane records for the{" "}
              <span className="font-mono text-foreground">{count}</span> selected host
              {count === 1 ? "" : "s"} and removes all services registered on them.
            </p>
            <div className="max-h-40 overflow-auto rounded border border-border/50 bg-muted/20 p-2 font-mono text-[11px] text-foreground/80">
              {hosts.map((h) => (
                <div key={h.agentId}>
                  {h.displayName || h.agentId}
                  {h.displayName ? ` · ${h.agentId}` : ""}
                </div>
              ))}
            </div>
            <p>
              Agents that are still running will re-enroll on the next heartbeat. Gone or unreachable hosts will
              disappear from this list.
            </p>
            {error && (
              <p className="text-red-600 dark:text-red-400 font-mono text-xs whitespace-pre-wrap">{error}</p>
            )}
          </div>
        </PortalModal>
      )}
    </>
  );
}
