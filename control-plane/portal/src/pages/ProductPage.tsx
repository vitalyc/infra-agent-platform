import { useEffect, useRef } from "react";
import type { ProductRegistryEntry } from "../api/client";
import { resolveProductBundleUrl } from "../lib/productBundle";

type ProductPageProps = {
  product: ProductRegistryEntry;
  scope: { environments: string[]; products: string[] };
};

export function ProductPage({ product, scope }: ProductPageProps) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    let cancelled = false;
    let mounted: HTMLElement | null = null;

    function onPortalNavigate(ev: Event) {
      const detail = (ev as CustomEvent<{ path?: string }>).detail;
      if (detail?.path) window.location.assign(detail.path);
    }

    (async () => {
      const bundleUrl = resolveProductBundleUrl(product);
      await import(/* @vite-ignore */ bundleUrl);
      if (cancelled) return;
      await customElements.whenDefined(product.element);
      if (cancelled || !hostRef.current) return;
      hostRef.current.innerHTML = "";
      const node = document.createElement(product.element);
      node.setAttribute("api-base", "");
      node.setAttribute("scope", JSON.stringify(scope));
      node.setAttribute("embedded", "1");
      node.addEventListener("portal-navigate", onPortalNavigate);
      hostRef.current.appendChild(node);
      mounted = node;
    })().catch((e) => {
      if (!hostRef.current) return;
      hostRef.current.innerHTML = `<pre style="color:#f87171;padding:1rem">${String(e)}</pre>`;
    });

    return () => {
      cancelled = true;
      mounted?.removeEventListener("portal-navigate", onPortalNavigate);
    };
  }, [product, scope]);

  return (
    <div className="space-y-3">
      <h1 className="text-lg font-semibold">{product.label}</h1>
      <div ref={hostRef} className="min-h-[320px] border border-border rounded-lg" />
    </div>
  );
}
