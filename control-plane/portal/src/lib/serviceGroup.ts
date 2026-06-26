import type { ServiceListItem } from "../api/client";

export function serviceGroupProduct(row: ServiceListItem): string {
  const fromGroup = row.group?.product;
  if (fromGroup != null && String(fromGroup).trim()) return String(fromGroup);
  const fromTags = row.tags?.product;
  if (fromTags != null && String(fromTags).trim()) return String(fromTags);
  return "";
}

export function serviceGroupClient(row: ServiceListItem): string {
  const fromGroup = row.group?.client;
  if (fromGroup != null && String(fromGroup).trim()) return String(fromGroup);
  const fromTags = row.tags?.client;
  if (fromTags != null && String(fromTags).trim()) return String(fromTags);
  return "";
}
