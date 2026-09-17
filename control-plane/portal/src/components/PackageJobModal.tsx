import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import type { HostListItem, PackageListItem } from "../api/client";
import {
  loadCatalogPackages,
  loadPackageCommandOptionsForPackage,
  queuePackageCommandJob,
  formatPackageVersionLabel,
  isWindowsHostPlatform,
  type PackageCommandOption,
} from "../lib/packageJob";
import {
  buildCatalogTagTree,
  catalogTreeHasPath,
  defaultCatalogFolder,
  firstFolderWithPackages,
  packageCommandCount,
  packageDescription,
  packageDisplayName,
  packageMatchesCatalogQuery,
  packageZipFileName,
  packagesInFolder,
  type CatalogTagNode,
} from "../lib/packageCatalogTree";
import { btnPrimaryClassName, inputClassName, PortalModal, SearchInput } from "./ui/portalUi";
import { cn } from "../lib/statusUi";

type PackageJobModalProps = {
  hosts: HostListItem[];
  onClose: () => void;
  onQueued?: (agentIds: string[], jobId: string) => void;
};

function hostPlatformKey(host: HostListItem): string {
  return String(host.commands_platform || host.os_family || "").trim();
}

function FolderTree(props: {
  nodes: CatalogTagNode[];
  selected: string;
  depth?: number;
  onSelect: (path: string) => void;
}) {
  const depth = props.depth || 0;
  return (
    <ul className={depth === 0 ? "space-y-0.5" : "mt-0.5 space-y-0.5"}>
      {props.nodes.map((node) => {
        const active = props.selected === node.path;
        return (
          <li key={node.path}>
            <button
              type="button"
              onClick={() => props.onSelect(node.path)}
              className={cn(
                "w-full text-left rounded-md px-2 py-1 text-xs transition-colors flex items-center justify-between gap-2",
                active ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
              )}
              style={{ paddingLeft: 8 + depth * 12 }}
            >
              <span className="truncate">{node.name}</span>
              <span
                className={cn(
                  "shrink-0 text-[10px] font-mono tabular-nums",
                  active ? "text-primary/80" : "text-muted-foreground/70",
                )}
              >
                {node.packageCount}
              </span>
            </button>
            {node.children.length > 0 ? (
              <FolderTree nodes={node.children} selected={props.selected} depth={depth + 1} onSelect={props.onSelect} />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

function CatalogFileChip({ name }: { name: string }) {
  return (
    <span className="inline-block max-w-full truncate px-1.5 py-0.5 rounded text-[10px] font-mono text-primary bg-primary/10">
      {name}
    </span>
  );
}

function PaneLabel({ children }: { children: string }) {
  return (
    <div className="shrink-0 px-3 py-1.5 text-[10px] font-mono uppercase tracking-wider text-muted-foreground/70">
      {children}
    </div>
  );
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
  const approvalSupported = isWindowsHostPlatform(hostPlatform || platformKeys[0] || "");

  const [loading, setLoading] = useState(true);
  const [catalogPlatform, setCatalogPlatform] = useState<string | null>(null);
  const [packages, setPackages] = useState<PackageListItem[]>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [folderPath, setFolderPath] = useState("");
  const [selectedPackageKey, setSelectedPackageKey] = useState("");
  const [commandOptions, setCommandOptions] = useState<PackageCommandOption[]>([]);
  const [commandsLoading, setCommandsLoading] = useState(false);
  const [commandsError, setCommandsError] = useState<string | null>(null);
  const [selectedCommandIdx, setSelectedCommandIdx] = useState("");
  const [requireApproval, setRequireApproval] = useState(approvalSupported);
  const [queueing, setQueueing] = useState(false);
  const [queuedJobIds, setQueuedJobIds] = useState<string[]>([]);
  const [queuedBatchId, setQueuedBatchId] = useState<string | null>(null);
  const [queueError, setQueueError] = useState<string | null>(null);
  const [catalogQuery, setCatalogQuery] = useState("");

  useEffect(() => {
    setRequireApproval(approvalSupported);
  }, [approvalSupported]);

  const matchingPackages = useMemo(
    () => (catalogQuery.trim() ? packages.filter((pkg) => packageMatchesCatalogQuery(pkg, catalogQuery)) : packages),
    [packages, catalogQuery],
  );
  const tagTree = useMemo(() => buildCatalogTagTree(matchingPackages), [matchingPackages]);
  const folderPackages = useMemo(
    () => packagesInFolder(matchingPackages, folderPath),
    [matchingPackages, folderPath],
  );
  const selectedPackage = useMemo(
    () => folderPackages.find((p) => p.package_key === selectedPackageKey) || null,
    [folderPackages, selectedPackageKey],
  );

  const selectedChoice =
    selectedCommandIdx !== "" && Number.isFinite(Number(selectedCommandIdx)) && commandOptions[Number(selectedCommandIdx)]
      ? commandOptions[Number(selectedCommandIdx)]
      : null;

  useEffect(() => {
    if (!primaryHost || mixedPlatforms) {
      setLoading(false);
      setPackages([]);
      setCatalogError(null);
      setFolderPath("");
      setSelectedPackageKey("");
      setCommandOptions([]);
      setQueuedJobIds([]);
      setQueuedBatchId(null);
      setQueueError(null);
      setCatalogQuery("");
      return;
    }

    let cancelled = false;
    setLoading(true);
    setCatalogError(null);
    setPackages([]);
    setFolderPath("");
    setSelectedPackageKey("");
    setCommandOptions([]);
    setSelectedCommandIdx("");
    setQueuedJobIds([]);
    setQueuedBatchId(null);
    setQueueError(null);
    setCatalogQuery("");

    loadCatalogPackages(primaryHost.agent_id, hostPlatform)
      .then(({ catalogPlatform: platform, packages: pkgRows }) => {
        if (cancelled) return;
        setCatalogPlatform(platform);
        setPackages(pkgRows);
        const tree = buildCatalogTagTree(pkgRows);
        setFolderPath(defaultCatalogFolder(tree));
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

  useEffect(() => {
    if (!primaryHost || !selectedPackage) {
      setCommandOptions([]);
      setCommandsLoading(false);
      setCommandsError(null);
      setSelectedCommandIdx("");
      return;
    }

    let cancelled = false;
    setCommandsLoading(true);
    setCommandsError(null);
    setCommandOptions([]);
    setSelectedCommandIdx("");
    setQueueError(null);

    loadPackageCommandOptionsForPackage({
      pkg: selectedPackage,
      catalogPlatform,
      agentId: primaryHost.agent_id,
    })
      .then((rows) => {
        if (cancelled) return;
        setCommandOptions(rows);
      })
      .catch((e) => {
        if (!cancelled) setCommandsError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled) setCommandsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [primaryHost, selectedPackage, catalogPlatform]);

  useEffect(() => {
    if (!matchingPackages.length) return;
    const inTree = Boolean(folderPath && catalogTreeHasPath(tagTree, folderPath));
    const currentCount = inTree ? packagesInFolder(matchingPackages, folderPath).length : 0;
    if (inTree && (!catalogQuery.trim() || currentCount > 0)) return;
    const next = catalogQuery.trim() ? firstFolderWithPackages(tagTree) : defaultCatalogFolder(tagTree);
    if (!next || next === folderPath) return;
    setFolderPath(next);
    setSelectedPackageKey("");
    setCommandOptions([]);
    setSelectedCommandIdx("");
  }, [tagTree, folderPath, matchingPackages, catalogQuery]);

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

  function selectFolder(path: string) {
    setFolderPath(path);
    setSelectedPackageKey("");
    setCommandOptions([]);
    setSelectedCommandIdx("");
    setQueueError(null);
  }

  async function handleQueue() {
    if (mixedPlatforms) {
      setQueueError("Selected hosts must share the same OS platform.");
      return;
    }
    if (!selectedChoice?.sha256) {
      setQueueError("Select a command from the list.");
      return;
    }
    setQueueing(true);
    setQueueError(null);
    try {
      const result = await queuePackageCommandJob({
        hosts: agentIds,
        hostPlatform,
        choice: selectedChoice,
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

  const queueDisabled =
    loading ||
    queueing ||
    queuedJobIds.length > 0 ||
    !selectedChoice ||
    mixedPlatforms ||
    !targets.length;

  return (
    <PortalModal
      title={targets.length > 1 ? `Queue package job (${targets.length} hosts)` : "Queue package job"}
      description={
        <>
          Pick a folder, then a package, then a command. For multi-step scripts, use{" "}
          <Link to="/injecto/install" className="text-primary hover:underline">
            Script Maker
          </Link>
          .
        </>
      }
      size="xl"
      fill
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
      <div className="flex flex-col text-sm min-h-0 flex-1 overflow-hidden">
        <div className="shrink-0 px-4 pt-3 pb-3 space-y-2">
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
        {!mixedPlatforms && !loading && !catalogError && packages.length > 0 ? (
          <SearchInput
            value={catalogQuery}
            onChange={setCatalogQuery}
            placeholder="Filter folders and packages…"
            className="w-full"
          />
        ) : null}
        </div>

        {mixedPlatforms ? (
          <div className="px-4 text-xs text-muted-foreground">Mixed OS platforms in selection.</div>
        ) : loading ? (
          <div className="px-4 text-xs text-muted-foreground">Loading catalog…</div>
        ) : catalogError ? (
          <div className="px-4 text-xs text-red-400">Catalog error: {catalogError}</div>
        ) : !packages.length ? (
          <div className="px-4 text-xs text-muted-foreground">No packages available for this host.</div>
        ) : !matchingPackages.length ? (
          <div className="px-4 text-xs text-muted-foreground">No folders or packages match this filter.</div>
        ) : (
          <div className="flex flex-1 min-h-0 overflow-hidden border-y border-border">
            <aside className="w-44 shrink-0 flex flex-col border-r border-border min-h-0">
              <PaneLabel>Folders</PaneLabel>
              <div className="flex-1 min-h-0 overflow-auto px-2 pb-2">
                <FolderTree nodes={tagTree} selected={folderPath} onSelect={selectFolder} />
              </div>
            </aside>
            <div className="flex-1 min-w-0 flex flex-col min-h-0">
              <section className="flex-1 min-h-0 flex flex-col">
                <PaneLabel>Packages</PaneLabel>
                <div className="flex-1 min-h-0 overflow-auto px-3 pb-2 space-y-1.5">
                  {folderPackages.length === 0 ? (
                    <div className="text-xs text-muted-foreground px-0.5 py-1">No packages in this folder.</div>
                  ) : (
                    folderPackages.map((pkg) => {
                      const active = pkg.package_key === selectedPackageKey;
                      const count = packageCommandCount(pkg);
                      const zipName = packageZipFileName(pkg);
                      return (
                        <button
                          key={pkg.package_key}
                          type="button"
                          onClick={() => {
                            setSelectedPackageKey(pkg.package_key);
                            setSelectedCommandIdx("");
                            setQueueError(null);
                          }}
                          className={cn(
                            "w-full text-left rounded-md border px-3 py-2 transition-colors",
                            active ? "border-primary/40 bg-primary/10" : "border-border bg-muted/10 hover:bg-muted/30",
                          )}
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="text-xs font-medium text-foreground">{packageDisplayName(pkg)}</span>
                            <span className="text-[10px] font-mono text-muted-foreground shrink-0">
                              {formatPackageVersionLabel(pkg.package_version).replace(/^\s/, "") || "—"}
                              {count ? ` · ${count} command${count === 1 ? "" : "s"}` : ""}
                            </span>
                          </div>
                          {zipName ? (
                            <div className="mt-0.5">
                              <CatalogFileChip name={zipName} />
                            </div>
                          ) : null}
                          {packageDescription(pkg) ? (
                            <p className="text-[11px] text-muted-foreground mt-1 leading-snug">{packageDescription(pkg)}</p>
                          ) : null}
                        </button>
                      );
                    })
                  )}
                </div>
              </section>
              <section className="flex-1 min-h-0 flex flex-col border-t border-border">
                <PaneLabel>Commands</PaneLabel>
                <div className="flex-1 min-h-0 overflow-auto px-3 pb-2">
                  {!selectedPackage ? (
                    <div className="text-xs text-muted-foreground px-0.5 py-1">Select a package to see its commands.</div>
                  ) : commandsLoading ? (
                    <div className="text-xs text-muted-foreground px-0.5 py-1">Loading commands…</div>
                  ) : commandsError ? (
                    <div className="text-xs text-red-400 px-0.5 py-1">{commandsError}</div>
                  ) : !commandOptions.length ? (
                    <div className="text-xs text-muted-foreground px-0.5 py-1">No install script for this host OS.</div>
                  ) : (
                    <div className="space-y-1.5">
                      {commandOptions.map((row, idx) => {
                        const active = selectedCommandIdx === String(idx);
                        const zipName = selectedPackage ? packageZipFileName(selectedPackage) : packageZipFileName(row);
                        return (
                          <label
                            key={`${row.package_key}-${row.command_ref}-${idx}`}
                            className={cn(
                              "flex items-start gap-2 rounded-md border px-3 py-2 cursor-pointer",
                              active ? "border-primary/40 bg-primary/10" : "border-border hover:bg-muted/20",
                            )}
                          >
                            <input
                              type="radio"
                              className="mt-0.5 accent-primary"
                              name="packageJobCommand"
                              checked={active}
                              onChange={() => setSelectedCommandIdx(String(idx))}
                            />
                            <span>
                              <span className="block text-xs text-foreground">
                                {row.display_name || row.command_ref}
                              </span>
                              <span className="flex flex-wrap gap-1 mt-0.5">
                                {zipName ? <CatalogFileChip name={zipName} /> : null}
                                {row.entry_relative_path ? <CatalogFileChip name={row.entry_relative_path} /> : null}
                              </span>
                              {row.approval_description ? (
                                <span className="block text-[11px] text-muted-foreground mt-0.5 leading-snug">
                                  {row.approval_description}
                                </span>
                              ) : null}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>
            </div>
          </div>
        )}

        <div className="shrink-0 px-4 pt-3 pb-3 space-y-2">
        {selectedChoice && (
          <div className="text-[11px] font-mono text-muted-foreground border border-border rounded-md p-2 bg-muted/10">
            <div>
              {selectedChoice.command_ref}
              {formatPackageVersionLabel(selectedChoice.package_version)} ← {selectedChoice.entry_relative_path}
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

        <div className="text-xs font-mono min-h-0 max-h-40 overflow-auto">
          {queueError && <div className="text-red-400">{queueError}</div>}
          {queuedJobIds.length > 0 && (
            <div className="space-y-2 text-foreground">
              <div>
                Queued {queuedJobIds.length} {queuedJobIds.length === 1 ? "job" : "jobs"}
                {queuedBatchId ? ` (${queuedBatchId})` : ""}
                {targets.length > 1 ? ` — one per host` : ""}.
              </div>
              {queuedJobIds.length > 1 && (
                <div className="text-muted-foreground">{queuedJobIds.join(", ")}</div>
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
          {!queueError && queuedJobIds.length === 0 ? (
            <div className="text-muted-foreground">Select a folder, package, and command, then queue the job.</div>
          ) : null}
        </div>
        </div>
      </div>
    </PortalModal>
  );
}
