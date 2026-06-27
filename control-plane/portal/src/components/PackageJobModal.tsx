import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { HostListItem } from "../api/client";
import { loadPackageCommandOptions, queuePackageCommandJob, type PackageCommandOption } from "../lib/packageJob";
import { btnPrimaryClassName, inputClassName, PortalModal } from "./ui/portalUi";

type PackageJobModalProps = {
  host: HostListItem;
  onClose: () => void;
  onQueued: (agentId: string, jobId: string) => void;
};

export function PackageJobModal({ host, onClose, onQueued }: PackageJobModalProps) {
  const agentId = host.agent_id;
  const hostPlatform = host.commands_platform || "";
  const osFamily = host.os_family || "";

  const [loading, setLoading] = useState(true);
  const [catalogPlatform, setCatalogPlatform] = useState<string | null>(null);
  const [options, setOptions] = useState<PackageCommandOption[]>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [selectedIdx, setSelectedIdx] = useState("");
  const [requireApproval, setRequireApproval] = useState(false);
  const [queueing, setQueueing] = useState(false);
  const [queuedJobId, setQueuedJobId] = useState<string | null>(null);
  const [queueError, setQueueError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setCatalogError(null);
    setOptions([]);
    setSelectedIdx("");
    setQueuedJobId(null);
    setQueueError(null);

    loadPackageCommandOptions(agentId, hostPlatform)
      .then(({ catalogPlatform: platform, options: rows }) => {
        if (cancelled) return;
        setCatalogPlatform(platform);
        setOptions(rows);
      })
      .catch((e) => {
        if (!cancelled) setCatalogError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [agentId, hostPlatform]);

  const hostLine = [agentId, hostPlatform && osFamily ? `${hostPlatform} / ${osFamily}` : hostPlatform || osFamily]
    .filter(Boolean)
    .join(" — ");

  const platformHint = catalogPlatform
    ? `Host OS: ${catalogPlatform} — showing commands/*.zip (cross-platform) + commands/${catalogPlatform}/`
    : "Select a host to filter install scripts (.sh vs .ps1/.cmd)";

  async function handleQueue() {
    const idx = selectedIdx !== "" ? Number(selectedIdx) : NaN;
    const choice = Number.isFinite(idx) && options[idx] ? options[idx] : null;
    if (!choice?.sha256) {
      setQueueError("Select a command from the list.");
      return;
    }
    setQueueing(true);
    setQueueError(null);
    try {
      const jobId = await queuePackageCommandJob({
        host: agentId,
        hostPlatform,
        choice,
        requireUserApproval: requireApproval,
      });
      setQueuedJobId(jobId || null);
      onQueued(agentId, jobId);
    } catch (e) {
      setQueueError(e instanceof Error ? e.message : String(e));
    } finally {
      setQueueing(false);
    }
  }

  return (
    <PortalModal
      title="Queue package job"
      size="lg"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={inputClassName("px-3 py-1.5 text-xs")}>
            Close
          </button>
          <button
            type="button"
            disabled={loading || queueing || !!queuedJobId || !options.length}
            onClick={() => void handleQueue()}
            className={btnPrimaryClassName("px-3 py-1.5 text-xs disabled:opacity-40 disabled:cursor-not-allowed")}
          >
            {queueing ? "Queueing…" : "Queue job"}
          </button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <p>
          Host <strong className="font-mono text-foreground">{hostLine}</strong>
        </p>
        <p className="text-xs text-muted-foreground">{platformHint}</p>
        <p className="text-xs text-muted-foreground leading-relaxed">
          Cross-platform zips live in <code className="text-primary/80">commands/*.zip</code> (each zip should contain{" "}
          <code className="text-primary/80">install.sh</code> and <code className="text-primary/80">install.ps1</code> or{" "}
          <code className="text-primary/80">.cmd</code>). OS-only extras may use{" "}
          <code className="text-primary/80">commands/AL2023/</code> or <code className="text-primary/80">commands/win/</code>.
          The agent downloads the bundle with its control token and runs the selected entry. Requires{" "}
          <code className="text-primary/80">agent-service</code> with{" "}
          <code className="text-primary/80">CONTROL_PLANE_BASE_URL</code> and package job polling.
        </p>

        <div>
          <label htmlFor="packageJobCommandSelect" className="block text-xs text-muted-foreground mb-1">
            Command
          </label>
          <select
            id="packageJobCommandSelect"
            className={inputClassName("w-full px-3 py-2 text-xs font-mono")}
            disabled={loading || !options.length}
            value={selectedIdx}
            onChange={(e) => setSelectedIdx(e.target.value)}
          >
            {loading && <option value="">Loading catalog…</option>}
            {!loading && catalogError && <option value="">Catalog error: {catalogError}</option>}
            {!loading && !catalogError && !options.length && (
              <option value="">
                (No install script for this host — add commands/&lt;pkg&gt;.zip with install.sh and/or install.ps1)
              </option>
            )}
            {!loading && !catalogError && options.length > 0 && (
              <>
                <option value="">Select a command…</option>
                {options.map((row, idx) => (
                  <option key={`${row.package_key}-${row.command_ref}-${idx}`} value={String(idx)}>
                    {row.command_ref} ← {row.entry_relative_path}
                  </option>
                ))}
              </>
            )}
          </select>
        </div>

        <label className="flex items-start gap-2 text-xs text-muted-foreground cursor-pointer">
          <input
            type="checkbox"
            className="mt-0.5 accent-primary"
            checked={requireApproval}
            onChange={(e) => setRequireApproval(e.target.checked)}
          />
          <span>
            Require approval on host (<code className="text-primary/80">agent-ui</code> at{" "}
            <code className="text-primary/80">http://127.0.0.1:&lt;AGENT_LOCAL_PORT&gt;/v1/ui/</code>)
          </span>
        </label>

        <div className="text-xs border border-border rounded-md p-3 bg-muted/20 min-h-[4rem] max-h-52 overflow-auto font-mono">
          {loading && <div className="text-muted-foreground">Loading command catalog…</div>}
          {queueError && <div className="text-red-400">{queueError}</div>}
          {queuedJobId && (
            <div className="space-y-2 text-foreground">
              <div>Queued package job {queuedJobId}.</div>
              <div className="flex flex-wrap gap-3">
                <Link
                  to={`/jobs?job=${encodeURIComponent(queuedJobId)}`}
                  className="text-primary hover:underline"
                  onClick={onClose}
                >
                  View job log →
                </Link>
                <button
                  type="button"
                  className="text-primary hover:underline"
                  onClick={() => {
                    onQueued(agentId, queuedJobId);
                    onClose();
                  }}
                >
                  Open in host panel →
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </PortalModal>
  );
}
