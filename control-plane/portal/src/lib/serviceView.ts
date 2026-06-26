import type { VisibilityState } from "@tanstack/react-table";

export const SERVICES_COLUMN_IDS = [
  "status",
  "service",
  "host",
  "pid",
  "app_version",
  "environment",
  "product",
  "role",
  "uptime",
  "cpu",
  "mem",
  "logs",
  "links",
  "install",
  "actions",
] as const;

export const SERVICES_COLUMN_LABELS: Record<(typeof SERVICES_COLUMN_IDS)[number], string> = {
  status: "Status",
  service: "Service",
  host: "Host",
  pid: "PID",
  app_version: "App Version",
  environment: "Environment",
  product: "Product",
  role: "Role",
  uptime: "Uptime",
  cpu: "CPU",
  mem: "Memory",
  logs: "Logs",
  links: "Links",
  install: "Install Root",
  actions: "Actions",
};

export function visibilityFromColumnIds(columnIds: string[]): VisibilityState {
  const vis: VisibilityState = { actions: true };
  for (const id of SERVICES_COLUMN_IDS) {
    if (id === "actions") continue;
    vis[id] = columnIds.includes(id);
  }
  return vis;
}

export function visibleColumnIds(visibility: VisibilityState): string[] {
  return SERVICES_COLUMN_IDS.filter((id) => id !== "actions" && visibility[id] !== false);
}
