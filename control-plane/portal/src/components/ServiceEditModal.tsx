import { useState } from "react";
import { updateServiceMetadata, type ServiceLink, type ServiceListItem } from "../api/client";
import { serviceGroupClient, serviceGroupProduct } from "../lib/serviceGroup";
import { btnGhostClassName, btnPrimaryClassName, inputClassName, PortalModal } from "./ui/portalUi";

type ServiceEditModalProps = {
  row: ServiceListItem;
  onClose: () => void;
  onSaved: () => void;
};

type LinkRow = { label: string; url: string };

function toLinkRows(links: ServiceLink[]): LinkRow[] {
  if (!links.length) return [{ label: "", url: "" }];
  return links.map((l) => ({ label: l.label || "", url: l.url || "" }));
}

function collectLinks(rows: LinkRow[]): ServiceLink[] {
  return rows
    .map((r) => ({ label: r.label.trim(), url: r.url.trim() }))
    .filter((r) => r.label || r.url);
}

export function ServiceEditModal({ row, onClose, onSaved }: ServiceEditModalProps) {
  const [product, setProduct] = useState(() => serviceGroupProduct(row));
  const [client, setClient] = useState(() => serviceGroupClient(row));
  const [links, setLinks] = useState<LinkRow[]>(() => toLinkRows(row.links || []));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      await updateServiceMetadata(row.host, {
        service_type: row.service,
        instance_key: row.instance_key,
        group: { product: product.trim(), client: client.trim() },
        links: collectLinks(links),
      });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  const title = `Edit groups & links — ${row.service} (${row.instance_key})`;

  return (
    <PortalModal
      title={title}
      onClose={onClose}
      size="lg"
      footer={
        <>
          <button type="button" onClick={onClose} className={btnGhostClassName()} disabled={saving}>
            Cancel
          </button>
          <button type="button" onClick={handleSave} className={btnPrimaryClassName()} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <label className="block text-xs text-muted-foreground mb-1">Product</label>
          <input
            className={inputClassName("w-full px-3 py-1.5")}
            value={product}
            onChange={(e) => setProduct(e.target.value)}
            placeholder="e.g. renderbox"
          />
        </div>
        <div>
          <label className="block text-xs text-muted-foreground mb-1">Client</label>
          <input
            className={inputClassName("w-full px-3 py-1.5")}
            value={client}
            onChange={(e) => setClient(e.target.value)}
            placeholder="e.g. acme-prod"
          />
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
                        placeholder="UI, Logs, Metrics"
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
                        onClick={() => setLinks((prev) => (prev.length <= 1 ? [{ label: "", url: "" }] : prev.filter((_, j) => j !== i)))}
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
        {error && <div className="text-sm text-red-400">{error}</div>}
      </div>
    </PortalModal>
  );
}
