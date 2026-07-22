import { useState } from "react";
import { updateServiceConfig, type ServiceLink, type ServiceListItem } from "../api/client";
import { serviceGroupClient, serviceGroupProduct } from "../lib/serviceGroup";
import { prettyOrDash } from "../lib/prettyJson";
import { btnGhostClassName, btnPrimaryClassName, inputClassName, PortalModal } from "./ui/portalUi";
import {
  discoverySourceBadgeClass,
  discoverySourceLabel,
  resolveDiscoverySource,
} from "../lib/serviceDiscovery";

type ServiceConfigModalProps = {
  row: ServiceListItem;
  onClose: () => void;
  onSaved?: () => void;
};

type LinkRow = { label: string; url: string };

function ConfigField({ label, value }: { label: string; value: unknown }) {
  return (
    <div>
      <div className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground/60 mb-1">{label}</div>
      <pre className="text-xs font-mono text-foreground/90 border border-border rounded-md p-2.5 bg-muted/20 whitespace-pre-wrap break-all max-h-48 overflow-y-auto">
        {prettyOrDash(value)}
      </pre>
    </div>
  );
}

function integrationLabel(row: ServiceListItem): string {
  const v = row.tags?.integration;
  if (v != null && String(v).trim()) return String(v);
  const source = resolveDiscoverySource(row);
  if (source === "pm2") return "pm2_only";
  if (source === "process_scan") return "process_scan";
  if (source === "app_register") return "agent_integrated";
  return "agent_integrated";
}

function integrationBadgeClass(label: string): string {
  if (label === "agent_integrated") return "bg-emerald-500/15 text-emerald-400 border-emerald-500/30";
  if (label === "pm2_only") return "bg-amber-500/15 text-amber-400 border-amber-500/30";
  return "bg-muted/40 text-muted-foreground border-border";
}

function toLinkRows(links: ServiceLink[]): LinkRow[] {
  if (!links.length) return [{ label: "", url: "" }];
  return links.map((l) => ({ label: l.label || "", url: l.url || "" }));
}

function collectLinks(rows: LinkRow[]): ServiceLink[] {
  return rows
    .map((r) => ({ label: r.label.trim(), url: r.url.trim() }))
    .filter((r) => r.url);
}

function primaryLogGlob(targets: unknown[]): string {
  if (!Array.isArray(targets)) return "";
  for (const t of targets) {
    if (typeof t === "string" && t.trim()) return t.trim();
    if (t && typeof t === "object" && "value" in t) {
      const v = String((t as { value?: string }).value || "").trim();
      if (v) return v;
    }
  }
  return "";
}

function logTargetsFromFolder(folder: string): { kind: string; value: string }[] {
  const raw = folder.trim();
  if (!raw) return [];
  const value = raw.includes("*") ? raw : `${raw.replace(/[/\\]+$/, "")}/*`;
  return [{ kind: "file_glob", value }];
}

export function ServiceConfigModal({ row, onClose, onSaved }: ServiceConfigModalProps) {
  const [environment, setEnvironment] = useState(() => String(row.environment || row.tags?.environment || "").trim());
  const [product, setProduct] = useState(() => serviceGroupProduct(row));
  const [client, setClient] = useState(() => serviceGroupClient(row));
  const [logFolder, setLogFolder] = useState(() => primaryLogGlob(row.log_targets as unknown[]));
  const [links, setLinks] = useState<LinkRow[]>(() => toLinkRows(row.links || []));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);

  const integration = integrationLabel(row);
  const source = resolveDiscoverySource(row);
  const title = `Service config — ${row.service} (${row.instance_key})`;

  async function handleSave() {
    setSaving(true);
    setError(null);
    setJobId(null);
    try {
      const result = await updateServiceConfig(row.host, {
        service_type: row.service,
        instance_key: row.instance_key,
        environment: environment.trim(),
        product: product.trim(),
        client: client.trim(),
        log_targets: logTargetsFromFolder(logFolder),
        links: collectLinks(links),
      });
      setJobId(result.job_id);
      onSaved?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <PortalModal
      title={title}
      onClose={onClose}
      size="lg"
      footer={
        <>
          <button type="button" onClick={onClose} className={btnGhostClassName()} disabled={saving}>
            {jobId ? "Close" : "Cancel"}
          </button>
          <button type="button" onClick={handleSave} className={btnPrimaryClassName()} disabled={saving}>
            {saving ? "Saving…" : "Save to host"}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground/60">Source</span>
            <span
              className={`inline-block px-2 py-0.5 text-[10px] font-mono rounded border ${discoverySourceBadgeClass(source)}`}
            >
              {discoverySourceLabel(source)}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground/60">Integration</span>
            <span
              className={`inline-block px-2 py-0.5 text-[10px] font-mono rounded border ${integrationBadgeClass(integration)}`}
            >
              {integration}
            </span>
          </div>
          {row.shared_pid ? (
            <span className="inline-block px-2 py-0.5 text-[10px] font-mono rounded border border-amber-500/30 bg-amber-500/15 text-amber-400">
              shared PID
            </span>
          ) : null}
        </div>

        <ConfigField label="Discovery" value={row.discovery} />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs text-muted-foreground mb-1">Environment</label>
            <input
              className={inputClassName("w-full px-3 py-1.5")}
              value={environment}
              onChange={(e) => setEnvironment(e.target.value)}
              placeholder="e.g. prod"
            />
          </div>
          <div>
            <label className="block text-xs text-muted-foreground mb-1">Product</label>
            <input
              className={inputClassName("w-full px-3 py-1.5")}
              value={product}
              onChange={(e) => setProduct(e.target.value)}
              placeholder="e.g. renderbox"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs text-muted-foreground mb-1">Client</label>
            <input
              className={inputClassName("w-full px-3 py-1.5")}
              value={client}
              onChange={(e) => setClient(e.target.value)}
              placeholder="e.g. acme-prod"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs text-muted-foreground mb-1">Log files folder (glob)</label>
            <input
              className={inputClassName("w-full px-3 py-1.5 font-mono text-xs")}
              value={logFolder}
              onChange={(e) => setLogFolder(e.target.value)}
              placeholder="C:/app/logs or C:/app/logs/*.log"
            />
            <p className="text-[10px] text-muted-foreground/60 mt-1">
              Saved on host under shared/service-config. PM2 out/err paths are merged automatically.
            </p>
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-medium text-foreground">Links</span>
            <button
              type="button"
              className={btnGhostClassName("py-1")}
              onClick={() => setLinks((prev) => [...prev, { label: "", url: "" }])}
            >
              Add link
            </button>
          </div>
          <div className="rounded-md border border-border overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-muted/30 text-[10px] font-mono uppercase tracking-wider text-muted-foreground/60">
                <tr>
                  <th className="text-left px-2 py-1.5 font-medium">Label</th>
                  <th className="text-left px-2 py-1.5 font-medium">URL</th>
                  <th className="w-10" />
                </tr>
              </thead>
              <tbody>
                {links.map((lnk, i) => (
                  <tr key={i} className="border-t border-border/50">
                    <td className="px-2 py-1.5">
                      <input
                        className={inputClassName("w-full px-2 py-1 text-xs")}
                        value={lnk.label}
                        onChange={(e) =>
                          setLinks((prev) => prev.map((r, j) => (j === i ? { ...r, label: e.target.value } : r)))
                        }
                        placeholder="UI, Logs"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        className={inputClassName("w-full px-2 py-1 text-xs")}
                        value={lnk.url}
                        onChange={(e) =>
                          setLinks((prev) => prev.map((r, j) => (j === i ? { ...r, url: e.target.value } : r)))
                        }
                        placeholder="https://..."
                      />
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      <button
                        type="button"
                        className="text-red-400 hover:text-red-300 text-sm px-1"
                        onClick={() =>
                          setLinks((prev) => (prev.length <= 1 ? [{ label: "", url: "" }] : prev.filter((_, j) => j !== i)))
                        }
                        aria-label="Remove link"
                      >
                        ×
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <ConfigField label="Install root" value={row.install_root} />
        <ConfigField label="Config roots" value={row.config_roots} />
        <ConfigField label="Config files" value={row.config_files} />
        <ConfigField label="Log targets (effective)" value={row.log_targets} />
        {(Array.isArray(row.cognito_pools) && row.cognito_pools.length > 0) || row.cognito_pools_error ? (
          <ConfigField
            label="Cognito pools"
            value={
              row.cognito_pools_error
                ? { error: row.cognito_pools_error, pools: row.cognito_pools ?? null }
                : row.cognito_pools
            }
          />
        ) : null}
        <ConfigField label="Safe config (sanitized values)" value={row.safe_config} />

        {jobId && (
          <div className="text-sm text-emerald-400/90">
            Queued config job <span className="font-mono">{jobId}</span>. Changes apply after the agent runs the job.
          </div>
        )}
        {error && <div className="text-sm text-red-400">{error}</div>}
      </div>
    </PortalModal>
  );
}
