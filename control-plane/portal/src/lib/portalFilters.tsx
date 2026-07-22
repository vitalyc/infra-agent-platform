import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { fetchHosts, fetchServices, type HostListItem, type ServiceListItem } from "../api/client";
import { hostEnvironmentsForFilter, hostProductsForFilter, hostTypeForFilter } from "./hostInventory";
import { UNASSIGNED, normalizeEnvForFilter, normalizeProductForFilter } from "./inventoryLabels";
import { serviceProduct } from "./serviceProduct";

const FILTER_POLL_MS = 60000;

type PortalFilterContextValue = {
  selectedEnvs: Set<string>;
  selectedProducts: Set<string>;
  selectedHostTypes: Set<string>;
  envOptions: string[];
  productOptions: string[];
  hostTypeOptions: string[];
  toggleEnv: (v: string) => void;
  clearEnvs: () => void;
  toggleProduct: (v: string) => void;
  clearProducts: () => void;
  toggleHostType: (v: string) => void;
  clearHostTypes: () => void;
  setSelectedEnvs: (values: Iterable<string>) => void;
  setSelectedProducts: (values: Iterable<string>) => void;
  setSelectedHostTypes: (values: Iterable<string>) => void;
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

function inventoryOptions(fromInventory: string[]): string[] {
  return [...new Set(fromInventory.filter(Boolean))].sort((a, b) => {
    if (a === UNASSIGNED) return 1;
    if (b === UNASSIGNED) return -1;
    return a.localeCompare(b);
  });
}

export function PortalFilterProvider({ children }: { children: ReactNode }) {
  const [hosts, setHosts] = useState<HostListItem[]>([]);
  const [services, setServices] = useState<ServiceListItem[]>([]);
  const [selectedEnvs, setSelectedEnvsState] = useState<Set<string>>(() => new Set());
  const [selectedProducts, setSelectedProductsState] = useState<Set<string>>(() => new Set());
  const [selectedHostTypes, setSelectedHostTypesState] = useState<Set<string>>(() => new Set());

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

  const inventoryEnvs = useMemo(() => {
    const fromHosts = hosts.flatMap((h) => hostEnvironmentsForFilter(h));
    const fromServices = services.map((s) => normalizeEnvForFilter(s.environment));
    return [...fromHosts, ...fromServices];
  }, [hosts, services]);

  const inventoryProducts = useMemo(() => {
    const fromHosts = hosts.flatMap((h) => hostProductsForFilter(h));
    const fromServices = services.map((s) => normalizeProductForFilter(serviceProduct(s)));
    return [...fromHosts, ...fromServices];
  }, [hosts, services]);

  const inventoryHostTypes = useMemo(() => hosts.map((h) => hostTypeForFilter(h)), [hosts]);

  const envOptions = useMemo(() => inventoryOptions(inventoryEnvs), [inventoryEnvs]);
  const productOptions = useMemo(() => inventoryOptions(inventoryProducts), [inventoryProducts]);
  const hostTypeOptions = useMemo(() => inventoryOptions(inventoryHostTypes), [inventoryHostTypes]);

  const setSelectedEnvs = useCallback((values: Iterable<string>) => setSelectedEnvsState(new Set(values)), []);
  const setSelectedProducts = useCallback((values: Iterable<string>) => setSelectedProductsState(new Set(values)), []);
  const setSelectedHostTypes = useCallback((values: Iterable<string>) => setSelectedHostTypesState(new Set(values)), []);
  const toggleEnv = useCallback((v: string) => toggleInSet(setSelectedEnvsState, v), []);
  const toggleProduct = useCallback((v: string) => toggleInSet(setSelectedProductsState, v), []);
  const toggleHostType = useCallback((v: string) => toggleInSet(setSelectedHostTypesState, v), []);
  const clearEnvs = useCallback(() => setSelectedEnvsState(new Set()), []);
  const clearProducts = useCallback(() => setSelectedProductsState(new Set()), []);
  const clearHostTypes = useCallback(() => setSelectedHostTypesState(new Set()), []);

  const value = useMemo(
    () => ({
      selectedEnvs,
      selectedProducts,
      selectedHostTypes,
      envOptions,
      productOptions,
      hostTypeOptions,
      toggleEnv,
      clearEnvs,
      toggleProduct,
      clearProducts,
      toggleHostType,
      clearHostTypes,
      setSelectedEnvs,
      setSelectedProducts,
      setSelectedHostTypes,
    }),
    [
      selectedEnvs,
      selectedProducts,
      selectedHostTypes,
      envOptions,
      productOptions,
      hostTypeOptions,
      toggleEnv,
      clearEnvs,
      toggleProduct,
      clearProducts,
      toggleHostType,
      clearHostTypes,
      setSelectedEnvs,
      setSelectedProducts,
      setSelectedHostTypes,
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

export function hostMatchesPortalHostTypeFilter(host: HostListItem, selectedHostTypes: Set<string>) {
  if (selectedHostTypes.size === 0) return true;
  return selectedHostTypes.has(hostTypeForFilter(host));
}

export { UNASSIGNED };
