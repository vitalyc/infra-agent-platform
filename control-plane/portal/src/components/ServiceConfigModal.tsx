import type { ServiceListItem } from "../api/client";
import { prettyOrDash } from "../lib/prettyJson";
import { PortalModal } from "./ui/portalUi";

type ServiceConfigModalProps = {
  row: ServiceListItem;
  onClose: () => void;
};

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

export function ServiceConfigModal({ row, onClose }: ServiceConfigModalProps) {
  const title = `Service config — ${row.service} (${row.instance_key})`;

  return (
    <PortalModal
      title={title}
      onClose={onClose}
      size="lg"
      footer={
        <button type="button" onClick={onClose} className="px-3 py-1.5 text-xs rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted/40 transition-colors">
          Close
        </button>
      }
    >
      <div className="space-y-4">
        <ConfigField label="Install root" value={row.install_root} />
        <ConfigField label="Config roots" value={row.config_roots} />
        <ConfigField label="Config files" value={row.config_files} />
        <ConfigField label="Log targets" value={row.log_targets} />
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
      </div>
    </PortalModal>
  );
}
