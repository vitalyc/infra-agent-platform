import type { HostListItem, HostType } from "../api/client";
import { UNASSIGNED, normalizeEnvForFilter, normalizeProductForFilter } from "./inventoryLabels";

/** Host tag keys used when API `products` is missing (fallback). Align with control-plane portalModel. */
export const HOST_PRODUCT_TAG_KEYS = ["product", "app", "tgi-portal-service"] as const;

export const HOST_TYPES = ["injecto", "general"] as const;

function hostTagRecord(host: HostListItem): Record<string, unknown> {
  return host.tags && typeof host.tags === "object" ? host.tags : {};
}

function productsFromHostTags(host: HostListItem): string[] {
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

function environmentsFromHostTags(host: HostListItem): string[] {
  const tags = hostTagRecord(host);
  return [normalizeEnvForFilter(tags.environment as string | undefined)];
}

/**
 * Environment values for host top-level filtering.
 * Prefer server `host.environments` (service ∪ host/EC2 union); fall back to host tags.
 */
export function hostEnvironmentsForFilter(host: HostListItem): string[] {
  if (Array.isArray(host.environments) && host.environments.length > 0) {
    return host.environments.map((e) => normalizeEnvForFilter(e));
  }
  return environmentsFromHostTags(host);
}

/**
 * Product values for host top-level filtering.
 * Prefer server `host.products` (service ∪ host/EC2 union); fall back to host tags.
 */
export function hostProductsForFilter(host: HostListItem): string[] {
  if (Array.isArray(host.products) && host.products.length > 0) {
    return host.products.map((p) => normalizeProductForFilter(p));
  }
  return productsFromHostTags(host);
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
