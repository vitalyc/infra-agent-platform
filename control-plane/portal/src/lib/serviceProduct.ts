import type { ServiceListItem } from "../api/client";

export function serviceProduct(row: ServiceListItem): string | null {
  if (row.tags?.product != null) return String(row.tags.product);
  if (row.group?.product != null) return String(row.group.product);
  return null;
}

export function serviceProductLabel(row: ServiceListItem): string {
  return serviceProduct(row) || "—";
}
