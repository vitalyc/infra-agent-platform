import type { VisibilityState } from "@tanstack/react-table";

export const HOSTS_COLUMN_IDS = [
  "status",
  "hostName",
  "os",
  "cpu",
  "mem",
  "disk",
  "sleep",
  "gpu",
  "services",
  "alerts",
  "lastSeen",
  "agentVer",
  "publicIp",
  "internalIp",
  "platform",
  "agentStatus",
  "environment",
  "product",
  "products",
  "environments",
  "liveCount",
  "missingCount",
  "deadCount",
  "metricsAt",
  "hostTags",
  "tagName",
  "injectoVer",
  "mediaLook",
  "mlPlugin",
  "blfishMode",
  "blfishDriver",
  "nvidiaCount",
] as const;

export const HOSTS_COLUMN_LABELS: Record<(typeof HOSTS_COLUMN_IDS)[number], string> = {
  status: "Status",
  hostName: "Host",
  os: "OS",
  cpu: "CPU / Peak",
  mem: "Mem / Peak",
  disk: "Disk / Peak",
  sleep: "Sleep",
  gpu: "GPU",
  services: "Services",
  alerts: "Alerts",
  lastSeen: "Last Seen",
  agentVer: "Agent Ver",
  publicIp: "Public IP",
  internalIp: "Internal IP",
  platform: "Platform",
  agentStatus: "Agent Status",
  environment: "Environment (tag)",
  product: "Product (tag)",
  products: "Products",
  environments: "Environments",
  liveCount: "Live Services",
  missingCount: "Missing Services",
  deadCount: "Dead Services",
  metricsAt: "Metrics Collected",
  hostTags: "Host Tags",
  tagName: "Name (tag)",
  injectoVer: "Injecto Ver",
  mediaLook: "MediaLook",
  mlPlugin: "ML Plugin",
  blfishMode: "Bluefish Mode",
  blfishDriver: "Bluefish Driver",
  nvidiaCount: "NVIDIA GPUs",
};

export function visibilityFromColumnIds(columnIds: string[]): VisibilityState {
  const vis: VisibilityState = { select: true, expander: true };
  for (const id of HOSTS_COLUMN_IDS) {
    vis[id] = columnIds.includes(id);
  }
  return vis;
}

export function visibleColumnIds(visibility: VisibilityState): string[] {
  return HOSTS_COLUMN_IDS.filter((id) => visibility[id] !== false);
}
