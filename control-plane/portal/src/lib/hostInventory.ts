import type { HostListItem, ServiceListItem } from "../api/client";
import { normalizeEnvForFilter, normalizeProductForFilter } from "./inventoryLabels";
import { serviceProduct } from "./serviceProduct";

type HostInventory = {
  environments: Set<string>;
  products: Set<string>;
};

function inventoryFromServices(services: ServiceListItem[]): Map<string, HostInventory> {
  const byHost = new Map<string, HostInventory>();
  for (const s of services) {
    let inv = byHost.get(s.host);
    if (!inv) {
      inv = { environments: new Set(), products: new Set() };
      byHost.set(s.host, inv);
    }
    inv.environments.add(normalizeEnvForFilter(s.environment));
    inv.products.add(normalizeProductForFilter(serviceProduct(s)));
  }
  return byHost;
}

/** Union host environments/products with live service inventory (for filtering). */
export function enrichHostsFromServices(hosts: HostListItem[], services: ServiceListItem[]): HostListItem[] {
  const byHost = inventoryFromServices(services);
  return hosts.map((host) => {
    const inv = byHost.get(host.agent_id);
    if (!inv) return host;
    const environments = new Set([...(host.environments || []), ...inv.environments]);
    const products = new Set([...(host.products || []), ...inv.products]);
    return {
      ...host,
      environments: [...environments],
      products: [...products],
    };
  });
}

export function hostEnvironmentsForFilter(host: HostListItem): string[] {
  return host.environments || [];
}

export function hostProductsForFilter(host: HostListItem): string[] {
  return host.products || [];
}
