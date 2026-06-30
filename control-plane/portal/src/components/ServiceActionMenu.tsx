import { createPm2ServiceActionJob, deleteServiceInstance, type ServiceListItem } from "../api/client";
import { buildPortalLogsHref } from "../lib/logsUrl";
import { resolvePm2ProcessName } from "../lib/pm2ServiceName";
import { ActionMenu, type ActionMenuItem } from "./ActionMenu";

type ServiceActionMenuProps = {
  row: ServiceListItem;
  className?: string;
  onChanged?: () => void;
  onViewConfig?: () => void;
  onEdit?: () => void;
};

export function ServiceActionMenu({ row, className, onChanged, onViewConfig, onEdit }: ServiceActionMenuProps) {
  const pm2Name = resolvePm2ProcessName(row);
  const isDead = row.status === "dead";
  const isLive = row.status === "live";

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

  async function runPm2Action(action: "restart" | "stop") {
    if (!pm2Name) return;
    const verb = action === "stop" ? "Stop" : "Restart";
    const msg = `${verb} PM2 process "${pm2Name}" for ${row.service} on ${row.host}?`;
    if (!window.confirm(msg)) return;
    try {
      const result = await createPm2ServiceActionJob({
        agentId: row.host,
        serviceType: row.service,
        instanceKey: row.instance_key,
        action,
      });
      window.alert(`Queued ${verb.toLowerCase()} job ${result.job_id}. Check Jobs tab for status.`);
      onChanged?.();
    } catch (e) {
      window.alert(e instanceof Error ? e.message : String(e));
    }
  }

  const pm2MissingTitle = pm2Name ? undefined : "Set tags.pm2_name on the service, or use service_type as PM2 name";
  const items: ActionMenuItem[] = [
    {
      label: "View Logs",
      onClick: () => {
        window.location.href = buildPortalLogsHref(row.host, row.service, row.instance_key);
      },
    },
    { label: "View Config", onClick: () => onViewConfig?.() },
    { label: "Edit", onClick: () => onEdit?.() },
    {
      label: "Restart",
      danger: true,
      disabled: isDead || !pm2Name,
      title: isDead ? "Service is dead" : pm2MissingTitle,
      onClick: () => void runPm2Action("restart"),
    },
    {
      label: "Stop",
      danger: true,
      disabled: !isLive || !pm2Name,
      title: !isLive ? "Service is not running" : pm2MissingTitle,
      onClick: () => void runPm2Action("stop"),
    },
  ];
  if (isDead) {
    items.push({ label: "Delete", danger: true, onClick: handleDelete });
  }

  return <ActionMenu items={items} className={className} />;
}
