import { GlobalFilters } from "./GlobalFilters";
import { usePageTitleState } from "../lib/pageTitle";
import { usePortalFilters, useShowGlobalFilters } from "../lib/portalFilters";

export function AppHeaderBar() {
  const pageTitle = usePageTitleState();
  const showFilters = useShowGlobalFilters();
  const {
    envOptions,
    productOptions,
    selectedEnvs,
    selectedProducts,
    toggleEnv,
    clearEnvs,
    toggleProduct,
    clearProducts,
  } = usePortalFilters();

  const hasFilters =
    showFilters && (envOptions.length > 0 || productOptions.length > 0);
  const hasTitle = Boolean(pageTitle?.title);

  if (!hasFilters && !hasTitle) return null;

  return (
    <div className="px-5 py-2.5 border-b border-border bg-card/30 shrink-0 flex items-start justify-between gap-6">
      <div className="flex-1 min-w-0">
        {hasFilters ? (
          <GlobalFilters
            envOptions={envOptions}
            productOptions={productOptions}
            selectedEnvs={selectedEnvs}
            selectedProducts={selectedProducts}
            onEnvToggle={toggleEnv}
            onEnvAll={clearEnvs}
            onProductToggle={toggleProduct}
            onProductAll={clearProducts}
            embedded
          />
        ) : null}
      </div>
      {hasTitle && pageTitle ? (
        <div className="text-right shrink-0 max-w-sm">
          <h1 className="text-lg font-semibold text-foreground tracking-tight leading-tight">{pageTitle.title}</h1>
          {pageTitle.description ? (
            <p className="text-xs text-muted-foreground mt-0.5 leading-snug">{pageTitle.description}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
