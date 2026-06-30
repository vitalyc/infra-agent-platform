import type { HostListItem } from "../api/client";
import { UNASSIGNED, normalizeEnvForFilter, normalizeProductForFilter } from "./inventoryLabels";

/** Host tag keys that contribute to the top-level Product filter on the Hosts tab. */
export const HOST_PRODUCT_TAG_KEYS = ["app", "tgi-portal-service"] as const;

function hostTagRecord(host: HostListItem): Record<string, unknown> {
  return host.tags && typeof host.tags === "object" ? host.tags : {};
}

/** Environment values for host top-level filtering (`tags.environment`). */
export function hostEnvironmentsForFilter(host: HostListItem): string[] {
  const tags = hostTagRecord(host);
  return [normalizeEnvForFilter(tags.environment as string | undefined)];
}

/** Product values for host top-level filtering (`tags.app`, `tags.tgi-portal-service`). */
export function hostProductsForFilter(host: HostListItem): string[] {
  const tags = hostTagRecord(host);
  const values: string[] = [];
  for (const key of HOST_PRODUCT_TAG_KEYS) {
    const raw = tags[key];
    if (raw != null && String(raw).trim()) {
      values.push(normalizeProductForFilter(String(raw)));
    }
  }
  if (!values.length) values.push(UNASSIGNED);
  return values;
}
