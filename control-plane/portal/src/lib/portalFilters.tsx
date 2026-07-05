import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { fetchHosts, fetchServices, type HostListItem, type PortalScope, type ServiceListItem } from "../api/client";
import { hostEnvironmentsForFilter, hostProductsForFilter } from "./hostInventory";
import { UNASSIGNED, normalizeEnvForFilter, normalizeProductForFilter } from "./inventoryLabels";
import { serviceProduct } from "./serviceProduct";

const FILTER_POLL_MS = 60000;

type PortalFilterContextValue = {
  scope: PortalScope;
  selectedEnvs: Set<string>;
  selectedProducts: Set<string>;
  envOptions: string[];
  productOptions: string[];
  toggleEnv: (v: string) => void;
  clearEnvs: () => void;
  toggleProduct: (v: string) => void;
  clearProducts: () => void;
  setSelectedEnvs: (values: Iterable<string>) => void;
  setSelectedProducts: (values: Iterable<string>) => void;
};

const PortalFilterContext = createContext<PortalFilterContextValue | null>(null);

function toggleInSet(setter: (fn: (prev: Set<string>) => Set<string>) => void, value: string) {
  setter((prev) => {
    const next = new Set(prev);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  });
}

function scopedAllowSet(list: string[] | undefined): Set<string> | null {
  const allowed = Array.isArray(list) ? list.filter((v) => v && v !== "*") : [];
  if (!allowed.length) return null;
  return new Set(allowed);
}

export function hostMatchesPortalScope(host: HostListItem, scope: PortalScope | undefined): boolean {
  const envAllow = scopedAllowSet(scope?.environments);
  if (envAllow) {
    const envs = hostEnvironmentsForFilter(host);
    if (!envs.some((e) => envAllow.has(e))) return false;
  }
  const prodAllow = scopedAllowSet(scope?.products);
  if (prodAllow) {
    const products = hostProductsForFilter(host);
    if (!products.some((p) => prodAllow.has(p))) return false;
  }
  return true;
}

export function serviceMatchesPortalScope(service: ServiceListItem, scope: PortalScope | undefined): boolean {
  const envAllow = scopedAllowSet(scope?.environments);
  if (envAllow && !envAllow.has(normalizeEnvForFilter(service.environment))) return false;
  const prodAllow = scopedAllowSet(scope?.products);
  if (prodAllow && !prodAllow.has(normalizeProductForFilter(serviceProduct(service)))) return false;
  return true;
}

function resolveOptions(
  scope: PortalScope | undefined,
  fromInventory: string[],
  scopeKey: "environments" | "products",
): string[] {
  const scoped = scope?.[scopeKey];
  const allowed = Array.isArray(scoped) ? scoped.filter((v) => v && v !== "*") : [];
  const inventory = [...new Set(fromInventory.filter(Boolean))].sort((a, b) => {
    if (a === UNASSIGNED) return 1;
    if (b === UNASSIGNED) return -1;
    return a.localeCompare(b);
  });

  if (!allowed.length) return inventory;

  const allowSet = new Set(allowed);
  const intersected = inventory.filter((v) => allowSet.has(v));
  if (inventory.length) return intersected.length ? intersected : inventory;

  return [...allowed].sort();
}

export function PortalFilterProvider({ scope, children }: { scope: PortalScope; children: ReactNode }) {
  const [hosts, setHosts] = useState<HostListItem[]>([]);
  const [services, setServices] = useState<ServiceListItem[]>([]);
  const [selectedEnvs, setSelectedEnvsState] = useState<Set<string>>(() => new Set());
  const [selectedProducts, setSelectedProductsState] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      Promise.all([fetchHosts(), fetchServices()])
        .then(([hostsResp, servicesResp]) => {
          if (!cancelled) {
            setHosts(hostsResp.hosts);
            setServices(servicesResp.services);
          }
        })
        .catch(() => {});

    load();
    const timer = window.setInterval(load, FILTER_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const visibleHosts = useMemo(
    () => hosts.filter((h) => hostMatchesPortalScope(h, scope)),
    [hosts, scope],
  );
  const visibleServices = useMemo(
    () => services.filter((s) => serviceMatchesPortalScope(s, scope)),
    [services, scope],
  );

  const inventoryEnvs = useMemo(() => {
    const fromHosts = visibleHosts.flatMap((h) => hostEnvironmentsForFilter(h));
    const fromServices = visibleServices.map((s) => normalizeEnvForFilter(s.environment));
    return [...fromHosts, ...fromServices];
  }, [visibleHosts, visibleServices]);

  const inventoryProducts = useMemo(() => {
    const fromHosts = visibleHosts.flatMap((h) => hostProductsForFilter(h));
    const fromServices = visibleServices.map((s) => normalizeProductForFilter(serviceProduct(s)));
    return [...fromHosts, ...fromServices];
  }, [visibleHosts, visibleServices]);

  const envOptions = useMemo(
    () => resolveOptions(scope, inventoryEnvs, "environments"),
    [scope, inventoryEnvs],
  );

  const productOptions = useMemo(
    () => resolveOptions(scope, inventoryProducts, "products"),
    [scope, inventoryProducts],
  );

  const setSelectedEnvs = useCallback((values: Iterable<string>) => setSelectedEnvsState(new Set(values)), []);
  const setSelectedProducts = useCallback((values: Iterable<string>) => setSelectedProductsState(new Set(values)), []);
  const toggleEnv = useCallback((v: string) => toggleInSet(setSelectedEnvsState, v), []);
  const toggleProduct = useCallback((v: string) => toggleInSet(setSelectedProductsState, v), []);
  const clearEnvs = useCallback(() => setSelectedEnvsState(new Set()), []);
  const clearProducts = useCallback(() => setSelectedProductsState(new Set()), []);

  const value = useMemo(
    () => ({
      scope,
      selectedEnvs,
      selectedProducts,
      envOptions,
      productOptions,
      toggleEnv,
      clearEnvs,
      toggleProduct,
      clearProducts,
      setSelectedEnvs,
      setSelectedProducts,
    }),
    [
      scope,
      selectedEnvs,
      selectedProducts,
      envOptions,
      productOptions,
      toggleEnv,
      clearEnvs,
      toggleProduct,
      clearProducts,
      setSelectedEnvs,
      setSelectedProducts,
    ],
  );

  return <PortalFilterContext.Provider value={value}>{children}</PortalFilterContext.Provider>;
}

export function usePortalFilters() {
  const ctx = useContext(PortalFilterContext);
  if (!ctx) throw new Error("usePortalFilters must be used within PortalFilterProvider");
  return ctx;
}

export function usePortalFiltersOptional() {
  return useContext(PortalFilterContext);
}

const GLOBAL_FILTER_PATH = /^\/(hosts|services)(\/|$)/;

export function useShowGlobalFilters() {
  const { pathname } = useLocation();
  return GLOBAL_FILTER_PATH.test(pathname);
}

export function matchesPortalEnvFilter(environment: string | null | undefined, selectedEnvs: Set<string>) {
  if (selectedEnvs.size === 0) return true;
  return selectedEnvs.has(normalizeEnvForFilter(environment));
}

export function matchesPortalProductFilter(product: string | null | undefined, selectedProducts: Set<string>) {
  if (selectedProducts.size === 0) return true;
  return selectedProducts.has(normalizeProductForFilter(product));
}

export function hostMatchesPortalEnvFilter(host: HostListItem, selectedEnvs: Set<string>) {
  if (selectedEnvs.size === 0) return true;
  const envs = hostEnvironmentsForFilter(host);
  return envs.some((e) => selectedEnvs.has(e));
}

export function hostMatchesPortalProductFilter(host: HostListItem, selectedProducts: Set<string>) {
  if (selectedProducts.size === 0) return true;
  const products = hostProductsForFilter(host);
  return products.some((p) => selectedProducts.has(p));
}

export { UNASSIGNED };
