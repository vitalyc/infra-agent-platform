import type { ServiceListItem } from "../api/client";

export type DiscoverySource = "app_register" | "pm2" | "process_scan" | "unknown";

const SOURCE_LABELS: Record<DiscoverySource, string> = {
  app_register: "app",
  pm2: "pm2",
  process_scan: "scan",
  unknown: "—",
};

export function resolveDiscoverySource(row: ServiceListItem): DiscoverySource {
  const fromDiscovery = row.discovery?.source;
  if (fromDiscovery === "app_register" || fromDiscovery === "pm2" || fromDiscovery === "process_scan") {
    return fromDiscovery;
  }
  const mode = row.tags?.discovery_mode != null ? String(row.tags.discovery_mode) : "";
  if (mode === "pm2") return "pm2";
  if (mode === "process_scan") return "process_scan";
  if (mode === "app_register") return "app_register";
  const integration = row.tags?.integration != null ? String(row.tags.integration) : "";
  if (integration === "pm2_only") return "pm2";
  if (integration === "process_scan") return "process_scan";
  if (integration === "agent_integrated") return "app_register";
  return "unknown";
}

export function discoverySourceLabel(source: DiscoverySource): string {
  return SOURCE_LABELS[source] || SOURCE_LABELS.unknown;
}

export function discoverySourceTitle(row: ServiceListItem): string {
  const d = row.discovery;
  const source = resolveDiscoverySource(row);
  const parts = [`source=${source}`];
  if (d?.method) parts.push(`method=${d.method}`);
  if (d?.pm2_name) parts.push(`pm2=${d.pm2_name}`);
  if (d?.executable) parts.push(`exe=${d.executable}`);
  if (d?.cwd) parts.push(`cwd=${d.cwd}`);
  if (d?.discovered_process_name) parts.push(`proc=${d.discovered_process_name}`);
  if (row.shared_pid) parts.push("shared_pid");
  return parts.join(" · ");
}

export function discoverySourceBadgeClass(source: DiscoverySource): string {
  if (source === "pm2") return "bg-amber-500/15 text-amber-400 border-amber-500/30";
  if (source === "process_scan") return "bg-sky-500/15 text-sky-400 border-sky-500/30";
  if (source === "app_register") return "bg-emerald-500/15 text-emerald-400 border-emerald-500/30";
  return "bg-muted/40 text-muted-foreground border-border";
}
