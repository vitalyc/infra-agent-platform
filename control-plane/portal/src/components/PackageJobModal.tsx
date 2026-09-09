import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { HostListItem } from "../api/client";
import {
  loadPackageCommandOptions,
  queuePackageCommandJob,
  formatPackageCommandOptionLabel,
  formatPackageListItemLabel,
  formatPackageVersionLabel,
  isWindowsHostPlatform,
  type PackageCommandOption,
} from "../lib/packageJob";
import type { PackageListItem } from "../api/client";
import { btnPrimaryClassName, inputClassName, PortalModal } from "./ui/portalUi";

type PackageJobModalProps = {
  hosts: HostListItem[];
  onClose: () => void;
  onQueued?: (agentIds: string[], jobId: string) => void;
};

function hostPlatformKey(host: HostListItem): string {
  return String(host.commands_platform || host.os_family || "").trim();
}

export function PackageJobModal({ hosts, onClose, onQueued }: PackageJobModalProps) {
  const targets = useMemo(() => hosts.filter((h) => h?.agent_id), [hosts]);
  const primaryHost = targets[0];
  const agentIds = targets.map((h) => h.agent_id);
  const hostPlatform = primaryHost ? hostPlatformKey(primaryHost) : "";

  const platformKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const h of targets) {
      const key = hostPlatformKey(h);
      if (key) keys.add(key);
    }
    return [...keys];
  }, [targets]);

  const mixedPlatforms = platformKeys.length > 1;
  // agent-ui popup only exists on Windows; Linux/headless has no interactive approval surface.
  const approvalSupported = isWindowsHostPlatform(hostPlatform || platformKeys[0] || "");

  const [loading, setLoading] = useState(true);
  const [catalogPlatform, setCatalogPlatform] = useState<string | null>(null);
  const [options, setOptions] = useState<PackageCommandOption[]>([]);
  const [packages, setPackages] = useState<PackageListItem[]>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [selectedIdx, setSelectedIdx] = useState("");
  const [requireApproval, setRequireApproval] = useState(approvalSupported);
  const [queueing, setQueueing] = useState(false);
  const [queuedJobIds, setQueuedJobIds] = useState<string[]>([]);
  const [queuedBatchId, setQueuedBatchId] = useState<string | null>(null);
  const [queueError, setQueueError] = useState<string | null>(null);

  useEffect(() => {
    setRequireApproval(approvalSupported);
  }, [approvalSupported]);

  const selectedChoice =
    selectedIdx !== "" && Number.isFinite(Number(selectedIdx)) && options[Number(selectedIdx)]
      ? options[Number(selectedIdx)]
      : null;

  useEffect(() => {
    if (!primaryHost || mixedPlatforms) {
      setLoading(false);
      setOptions([]);
      setPackages([]);
      setCatalogError(null);
      setSelectedIdx("");
      setQueuedJobIds([]);
      setQueuedBatchId(null);
      setQueueError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setCatalogError(null);
    setOptions([]);
    setPackages([]);
    setSelectedIdx("");
    setQueuedJobIds([]);
    setQueuedBatchId(null);
    setQueueError(null);

    loadPackageCommandOptions(primaryHost.agent_id, hostPlatform)
      .then(({ catalogPlatform: platform, packages: pkgRows, options: rows }) => {
        if (cancelled) return;
        setCatalogPlatform(platform);
        setPackages(pkgRows);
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
  }, [primaryHost, hostPlatform, mixedPlatforms]);

  const hostSummary =
    targets.length === 1
      ? [primaryHost.agent_id, hostPlatform && primaryHost.os_family ? `${hostPlatform} / ${primaryHost.os_family}` : hostPlatform || primaryHost.os_family]
          .filter(Boolean)
          .join(" — ")
      : `${targets.length} hosts (${platformKeys[0] || "unknown OS"})`;

  const platformHint = mixedPlatforms
    ? `Selected hosts use different OS platforms (${platformKeys.join(", ")}). Select hosts with the same platform to deploy one package command.`
    : catalogPlatform
      ? `Host OS: ${catalogPlatform} — showing commands/*.zip (cross-platform) + commands/${catalogPlatform}/`
      : "Select a host to filter install scripts (.sh vs .ps1/.cmd)";

  async function handleQueue() {
    if (mixedPlatforms) {
      setQueueError("Selected hosts must share the same OS platform.");
      return;
    }
    const idx = selectedIdx !== "" ? Number(selectedIdx) : NaN;
    const choice = Number.isFinite(idx) && options[idx] ? options[idx] : null;
    if (!choice?.sha256) {
      setQueueError("Select a command from the list.");
      return;
    }
    setQueueing(true);
    setQueueError(null);
    try {
      const result = await queuePackageCommandJob({
        hosts: agentIds,
        hostPlatform,
        choice,
        requireUserApproval: approvalSupported && requireApproval,
      });
      setQueuedJobIds(result.job_ids);
      setQueuedBatchId(result.batch_id);
      onQueued?.(agentIds, result.job_id);
    } catch (e) {
      setQueueError(e instanceof Error ? e.message : String(e));
    } finally {
      setQueueing(false);
    }
  }

  const queueDisabled = loading || queueing || queuedJobIds.length > 0 || !options.length || mixedPlatforms || !targets.length;

  return (
    <PortalModal
      title={targets.length > 1 ? `Queue package job (${targets.length} hosts)` : "Queue package job"}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={inputClassName("px-3 py-1.5 text-xs")}>
            Close
          </button>
          <button
            type="button"
            disabled={queueDisabled}
            onClick={() => void handleQueue()}
            className={btnPrimaryClassName("px-3 py-1.5 text-xs disabled:opacity-40 disabled:cursor-not-allowed")}
          >
            {queueing ? "Queueing…" : targets.length > 1 ? `Queue ${targets.length} jobs` : "Queue job"}
          </button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <p>
          {targets.length === 1 ? (
            <>
              Host <strong className="font-mono text-foreground">{hostSummary}</strong>
            </>
          ) : (
            <>
              Targets <strong className="font-mono text-foreground">{hostSummary}</strong>
            </>
          )}
        </p>
        {targets.length > 1 && (
          <div className="text-xs font-mono text-muted-foreground border border-border rounded-md p-2 max-h-24 overflow-auto">
            {targets.map((h) => (
              <div key={h.agent_id}>{h.agent_id}</div>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">{platformHint}</p>
        <p className="text-xs text-muted-foreground leading-relaxed">
          Cross-platform zips live in <code className="text-primary/80">commands/*.zip</code> (each zip should contain{" "}
          <code className="text-primary/80">install.sh</code> and <code className="text-primary/80">install.ps1</code> or{" "}
          <code className="text-primary/80">.cmd</code>). OS-only extras may use{" "}
          <code className="text-primary/80">commands/AL2023/</code> or <code className="text-primary/80">commands/win/</code>.
          The agent downloads the bundle with its control token and runs the selected entry. Requires{" "}
          <code className="text-primary/80">agent-service</code> with{" "}
          <code className="text-primary/80">CONTROL_PLANE_BASE_URL</code> and package job polling. For multi-step
          scripts or publishing custom zips, use{" "}
          <Link to="/injecto/install" className="text-primary hover:underline">
            Script Maker
          </Link>
          ; this dialog stays the one-shot catalog runner.
        </p>

        <div>
          <div className="text-xs text-muted-foreground mb-1">Packages</div>
          {!loading && !catalogError && !mixedPlatforms && packages.length > 0 && (
            <div className="text-xs font-mono border border-border rounded-md p-2 mb-3 bg-muted/20">
              {packages.map((pkg) => (
                <div key={pkg.package_key}>{formatPackageListItemLabel(pkg)}</div>
              ))}
            </div>
          )}
          {!loading && !catalogError && !mixedPlatforms && !packages.length && (
            <div className="text-xs text-muted-foreground mb-3">No packages available for this host.</div>
          )}

          <label htmlFor="packageJobCommandSelect" className="block text-xs text-muted-foreground mb-1">
            Command
          </label>
          <select
            id="packageJobCommandSelect"
            className={inputClassName("w-full px-3 py-2 text-xs font-mono")}
            disabled={loading || !options.length || mixedPlatforms}
            value={selectedIdx}
            onChange={(e) => setSelectedIdx(e.target.value)}
          >
            {mixedPlatforms && <option value="">Mixed OS platforms in selection</option>}
            {loading && <option value="">Loading catalog…</option>}
            {!loading && catalogError && <option value="">Catalog error: {catalogError}</option>}
            {!loading && !catalogError && !mixedPlatforms && !options.length && (
              <option value="">
                (No install script for this host — add commands/&lt;pkg&gt;.zip with install.sh and/or install.ps1)
              </option>
            )}
            {!loading && !catalogError && !mixedPlatforms && options.length > 0 && (
              <>
                <option value="">Select a command…</option>
                {options.map((row, idx) => (
                  <option key={`${row.package_key}-${row.command_ref}-${idx}`} value={String(idx)}>
                    {formatPackageCommandOptionLabel(row)}
                  </option>
                ))}
              </>
            )}
          </select>
        </div>

        {selectedChoice && (
          <div className="text-xs font-mono text-muted-foreground border border-border rounded-md p-2 bg-muted/10">
            <div>
              {selectedChoice.package_key}
              {formatPackageVersionLabel(selectedChoice.package_version)}
            </div>
            {selectedChoice.sha256 && <div className="mt-1 break-all">sha256: {selectedChoice.sha256}</div>}
          </div>
        )}

        {approvalSupported ? (
          <label className="flex items-start gap-2 text-xs text-muted-foreground cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5 accent-primary"
              checked={requireApproval}
              onChange={(e) => setRequireApproval(e.target.checked)}
            />
            <span>
              Require approval on host (<code className="text-primary/80">agent-ui</code> at{" "}
              <code className="text-primary/80">http://127.0.0.1:&lt;AGENT_LOCAL_PORT&gt;/v1/ui/</code>). Host user has ~10
              minutes to respond; otherwise the job auto-accepts and runs.
            </span>
          </label>
        ) : (
          <p className="text-xs text-muted-foreground">
            User approval is skipped on this host OS — <code className="text-primary/80">agent-ui</code> popups are
            Windows-only. The job runs as soon as the agent picks it up.
          </p>
        )}

        <div className="text-xs border border-border rounded-md p-3 bg-muted/20 min-h-[4rem] max-h-52 overflow-auto font-mono">
          {loading && <div className="text-muted-foreground">Loading command catalog…</div>}
          {queueError && <div className="text-red-400">{queueError}</div>}
          {queuedJobIds.length > 0 && (
            <div className="space-y-2 text-foreground">
              <div>
                Queued {queuedJobIds.length} {queuedJobIds.length === 1 ? "job" : "jobs"}
                {queuedBatchId ? ` (${queuedBatchId})` : ""}
                {targets.length > 1 ? ` — one per host` : ""}.
              </div>
              {queuedJobIds.length > 1 && (
                <div className="text-muted-foreground">
                  {queuedJobIds.join(", ")}
                </div>
              )}
              <div className="flex flex-wrap gap-3">
                <Link
                  to={`/jobs?job=${encodeURIComponent(queuedJobIds[0])}`}
                  className="text-primary hover:underline"
                  onClick={onClose}
                >
                  {queuedJobIds.length > 1 ? "View jobs →" : "View job log →"}
                </Link>
                {targets.length === 1 && queuedJobIds[0] && (
                  <button
                    type="button"
                    className="text-primary hover:underline"
                    onClick={() => {
                      onQueued?.(agentIds, queuedJobIds[0]);
                      onClose();
                    }}
                  >
                    Open in host panel →
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </PortalModal>
  );
}
