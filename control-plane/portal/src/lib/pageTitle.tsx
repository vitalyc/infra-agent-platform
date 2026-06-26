import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type PageTitleState = {
  title: string;
  description?: string;
};

type PageTitleContextValue = {
  pageTitle: PageTitleState | null;
  setPageTitle: (value: PageTitleState | null) => void;
};

const PageTitleContext = createContext<PageTitleContextValue | null>(null);

export function PageTitleProvider({ children }: { children: ReactNode }) {
  const [pageTitle, setPageTitleState] = useState<PageTitleState | null>(null);
  const setPageTitle = useCallback((value: PageTitleState | null) => setPageTitleState(value), []);
  const ctx = useMemo(() => ({ pageTitle, setPageTitle }), [pageTitle, setPageTitle]);
  return <PageTitleContext.Provider value={ctx}>{children}</PageTitleContext.Provider>;
}

export function usePageTitle(title: string, description?: string) {
  const ctx = useContext(PageTitleContext);
  if (!ctx) throw new Error("usePageTitle must be used within PageTitleProvider");

  useEffect(() => {
    ctx.setPageTitle({ title, description });
    return () => ctx.setPageTitle(null);
  }, [title, description, ctx.setPageTitle]);
}

export function usePageTitleState() {
  return useContext(PageTitleContext)?.pageTitle ?? null;
}
