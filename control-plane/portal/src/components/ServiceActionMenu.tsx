import { deleteServiceInstance, type ServiceListItem } from "../api/client";
import { buildPortalLogsHref } from "../lib/logsUrl";
import { ActionMenu, type ActionMenuItem } from "./ActionMenu";

const PHASE1_TITLE = "Phase 1 — coming soon";

type ServiceActionMenuProps = {
  row: ServiceListItem;
  className?: string;
  onChanged?: () => void;
  onViewConfig?: () => void;
  onEdit?: () => void;
};

export function ServiceActionMenu({ row, className, onChanged, onViewConfig, onEdit }: ServiceActionMenuProps) {
  async function handleDelete() {
    const msg = `Delete dead service entry ${row.service} (${row.instance_key}) from host ${row.host}?`;
    if (!window.confirm(msg)) return;
    try {
      await deleteServiceInstance(row.host, row.service, row.instance_key);
      onChanged?.();
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    }
  }

  const isDead = row.status === "dead";
  const items: ActionMenuItem[] = [
    {
      label: "View Logs",
      onClick: () => {
        window.location.href = buildPortalLogsHref(row.host, row.service, row.instance_key);
      },
    },
    { label: "View Config", onClick: () => onViewConfig?.() },
    { label: "Edit", onClick: () => onEdit?.() },
    { label: "Restart", danger: true, disabled: true, title: PHASE1_TITLE },
    { label: "Stop", danger: true, disabled: true, title: PHASE1_TITLE },
  ];
  if (isDead) {
    items.push({ label: "Delete", danger: true, onClick: handleDelete });
  }

  return <ActionMenu items={items} className={className} />;
}
