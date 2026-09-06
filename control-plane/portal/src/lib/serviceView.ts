import type { VisibilityState } from "@tanstack/react-table";

export const SERVICES_COLUMN_IDS = [
  "status",
  "service",
  "host",
  "source",
  "pid",
  "app_version",
  "environment",
  "product",
  "role",
  "uptime",
  "cpu",
  "mem",
  "httpRpm",
  "httpP95",
  "heapPct",
  "heapMb",
  "loopP95",
  "logs",
  "links",
  "install",
  "actions",
  "instanceKey",
  "client",
  "displayHostname",
  "hostEnvironment",
  "hostProduct",
  "heartbeat",
  "missingSince",
  "lastStarted",
  "configRoots",
  "configFiles",
  "logTargets",
  "health",
  "counters",
  "safeConfig",
  "serviceTags",
  "tagName",
] as const;

/** Default columns for services nested under an expanded host row (no host column). */
export const HOST_PANEL_SERVICE_COLUMNS = [
  "status",
  "service",
  "source",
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
  "actions",
] as const;

export const SERVICES_COLUMN_LABELS: Record<(typeof SERVICES_COLUMN_IDS)[number], string> = {
  status: "Status",
  service: "Service",
  host: "Host",
  source: "Source",
  pid: "PID",
  app_version: "App Version",
  environment: "Environment",
  product: "Product",
  role: "Role",
  uptime: "Uptime",
  cpu: "CPU",
  mem: "Memory",
  httpRpm: "HTTP rpm",
  httpP95: "HTTP p95",
  heapPct: "Heap %",
  heapMb: "Heap MB",
  loopP95: "Loop p95",
  logs: "Logs",
  links: "Links",
  install: "Install Root",
  actions: "Actions",
  instanceKey: "Instance Key",
  client: "Client",
  displayHostname: "Display Hostname",
  hostEnvironment: "Host Environment",
  hostProduct: "Host Product",
  heartbeat: "Heartbeat",
  missingSince: "Missing Since",
  lastStarted: "Last Started",
  configRoots: "Config Roots",
  configFiles: "Config Files",
  logTargets: "Log Targets",
  health: "Health",
  counters: "Counters",
  safeConfig: "Safe Config",
  serviceTags: "Service Tags",
  tagName: "Name (tag)",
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
