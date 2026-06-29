import type { ServiceListItem } from "../api/client";

/** PM2 process name for a service row (tags.pm2_name, else service_type). */
export function resolvePm2ProcessName(
  row: Pick<ServiceListItem, "service" | "tags" | "group">,
): string | null {
  const tags = row.tags && typeof row.tags === "object" ? row.tags : {};
  const group = row.group && typeof row.group === "object" ? row.group : {};
  const candidates = [
    tags.pm2_name,
    tags.pm2Name,
    group.pm2_name,
    group.pm2Name,
    tags.name,
    group.name,
    row.service,
  ];
  for (const value of candidates) {
    const name = String(value ?? "").trim();
    if (name) return name;
  }
  return null;
}
