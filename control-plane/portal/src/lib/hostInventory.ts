import type { HostListItem, HostType } from "../api/client";
import { UNASSIGNED, normalizeEnvForFilter, normalizeProductForFilter } from "./inventoryLabels";

/** Host tag keys that contribute to the top-level Product filter on the Hosts tab. */
export const HOST_PRODUCT_TAG_KEYS = ["app", "tgi-portal-service"] as const;

export const HOST_TYPES = ["injecto", "general"] as const;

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

/**
 * Workload class for host filtering.
 * Prefer server `host_type`; fall back to injecto facts (same rule as control-plane).
 */
export function hostTypeForFilter(host: HostListItem): HostType {
  if (host.host_type === "injecto" || host.host_type === "general") return host.host_type;
  if (host.injecto?.present || host.injecto?.injecto_version) return "injecto";
  return "general";
}

export function isInjectoHost(host: HostListItem): boolean {
  return hostTypeForFilter(host) === "injecto";
}
