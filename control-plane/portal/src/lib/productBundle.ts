import type { ProductRegistryEntry } from "../api/client";

function isLocalControlPlaneHost() {
  const h = window.location.hostname;
  return h === "localhost" || h === "127.0.0.1";
}

/**
 * Dev WC script from product Vite (e.g. :5176) when:
 * - portal Vite dev (5175), or
 * - portal served from local control-plane (8090) — typical npm start workflow
 * Override: ?productBundle=prod | ?productBundle=dev
 */
export function resolveProductBundleUrl(product: ProductRegistryEntry): string {
  if (!product.devBundle) return product.bundle;

  const params = new URLSearchParams(window.location.search);
  const override = params.get("productBundle");
  if (override === "prod") return product.bundle;
  if (override === "dev") return product.devBundle;

  if (import.meta.env.DEV || isLocalControlPlaneHost()) {
    return product.devBundle;
  }
  return product.bundle;
}
