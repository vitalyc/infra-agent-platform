import { useCallback, useEffect, useMemo, useState } from "react";
import { Navigate, Route, Routes, useNavigate, useParams } from "react-router-dom";
import {
  fetchAuthMe,
  fetchHostsViews,
  fetchProducts,
  fetchServicesViews,
  type AuthSession,
  type HostsView,
  type ProductRegistryEntry,
  type ServicesView,
} from "./api/client";
import { Shell } from "./components/Shell";
import { AlertsPage } from "./pages/AlertsPage";
import { HostsPage } from "./pages/HostsPage";
import { InjectoInstallPage } from "./pages/InjectoInstallPage";
import { JobsPage } from "./pages/JobsPage";
import { LogsPage } from "./pages/LogsPage";
import { ProductPage } from "./pages/ProductPage";
import { ServicesPage } from "./pages/ServicesPage";
import { SleepPage } from "./pages/SleepPage";

const LAST_HOSTS_VIEW_KEY = "portal.lastHostsViewId";
const LAST_SERVICES_VIEW_KEY = "portal.lastServicesViewId";

export default function App() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [hostViews, setHostViews] = useState<HostsView[]>([]);
  const [serviceViews, setServiceViews] = useState<ServicesView[]>([]);
  const [products, setProducts] = useState<ProductRegistryEntry[]>([]);
  const [bootError, setBootError] = useState<string | null>(null);

  const reloadViews = useCallback(async () => {
    const [hosts, services] = await Promise.all([fetchHostsViews(), fetchServicesViews()]);
    setHostViews(hosts.views);
    setServiceViews(services.views);
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [me, hosts, services, productResp] = await Promise.all([
          fetchAuthMe(),
          fetchHostsViews(),
          fetchServicesViews(),
          fetchProducts(),
        ]);
        setSession(me);
        setHostViews(hosts.views);
        setServiceViews(services.views);
        setProducts(productResp.products || []);
      } catch (e) {
        setBootError(e instanceof Error ? e.message : String(e));
      }
    })();
  }, []);

  async function handleLogout() {
    await fetch("/auth/logout", { method: "POST", credentials: "include" });
    window.location.href = "/login";
  }

  if (bootError) {
    return <div className="p-6 text-red-400">Boot failed: {bootError}</div>;
  }
  if (!session) {
    return <div className="p-6 text-white/60">Loading portal…</div>;
  }

  return (
    <Routes>
      <Route
        element={
          <Shell
            session={session}
            hostViews={hostViews}
            serviceViews={serviceViews}
            products={products}
            onLogout={handleLogout}
          />
        }
      >
        <Route index element={<DefaultHostsRedirect hostViews={hostViews} />} />
        <Route path="hosts/:viewId" element={<HostsRoute hostViews={hostViews} onViewSaved={reloadViews} />} />
        <Route path="services" element={<DefaultServicesRedirect serviceViews={serviceViews} />} />
        <Route path="services/:viewId" element={<ServicesRoute serviceViews={serviceViews} onViewSaved={reloadViews} />} />
        <Route path="logs" element={<LogsPage />} />
        <Route path="jobs" element={<JobsPage />} />
        <Route path="alerts" element={<AlertsPage />} />
        <Route path="sleep" element={<SleepPage />} />
        <Route path="agent-install" element={<Navigate to="/products/s3-files" replace />} />
        <Route path="injecto/install" element={<InjectoInstallPage />} />
        <Route path="products/:productId" element={<ProductRoute products={products} scope={session.scope} />} />
      </Route>
    </Routes>
  );
}

function DefaultHostsRedirect({ hostViews }: { hostViews: HostsView[] }) {
  const saved = typeof localStorage !== "undefined" ? localStorage.getItem(LAST_HOSTS_VIEW_KEY) : null;
  const target = saved && hostViews.some((v) => v.id === saved) ? saved : "all";
  return <Navigate to={`/hosts/${target}`} replace />;
}

function DefaultServicesRedirect({ serviceViews }: { serviceViews: ServicesView[] }) {
  const saved = typeof localStorage !== "undefined" ? localStorage.getItem(LAST_SERVICES_VIEW_KEY) : null;
  const target = saved && serviceViews.some((v) => v.id === saved) ? saved : "all";
  return <Navigate to={`/services/${target}`} replace />;
}

function HostsRoute({
  hostViews,
  onViewSaved,
}: {
  hostViews: HostsView[];
  onViewSaved: () => void;
}) {
  const { viewId } = useParams();
  const navigate = useNavigate();
  const view = useMemo(() => hostViews.find((v) => v.id === viewId) || hostViews[0], [hostViews, viewId]);

  useEffect(() => {
    if (viewId && hostViews.some((v) => v.id === viewId)) {
      localStorage.setItem(LAST_HOSTS_VIEW_KEY, viewId);
    }
  }, [viewId, hostViews]);

  useEffect(() => {
    if (viewId && !hostViews.some((v) => v.id === viewId) && hostViews.length) {
      navigate(`/hosts/${hostViews[0].id}`, { replace: true });
    }
  }, [viewId, hostViews, navigate]);

  if (!view) return <div className="text-white/50">No host views configured.</div>;
  return <HostsPage view={view} onViewSaved={onViewSaved} />;
}

function ServicesRoute({
  serviceViews,
  onViewSaved,
}: {
  serviceViews: ServicesView[];
  onViewSaved: () => void;
}) {
  const { viewId } = useParams();
  const navigate = useNavigate();
  const view = useMemo(() => serviceViews.find((v) => v.id === viewId) || serviceViews[0], [serviceViews, viewId]);

  useEffect(() => {
    if (viewId && serviceViews.some((v) => v.id === viewId)) {
      localStorage.setItem(LAST_SERVICES_VIEW_KEY, viewId);
    }
  }, [viewId, serviceViews]);

  useEffect(() => {
    if (viewId && !serviceViews.some((v) => v.id === viewId) && serviceViews.length) {
      navigate(`/services/${serviceViews[0].id}`, { replace: true });
    }
  }, [viewId, serviceViews, navigate]);

  if (!view) return <div className="text-white/50">No service views configured.</div>;
  return <ServicesPage view={view} onViewSaved={onViewSaved} />;
}

function ProductRoute({
  products,
  scope,
}: {
  products: ProductRegistryEntry[];
  scope: AuthSession["scope"];
}) {
  const { productId } = useParams();
  const product = products.find((p) => p.id === productId || p.route.endsWith(`/${productId}`));
  if (!product) return <div className="text-white/50">Unknown product plugin.</div>;
  return <ProductPage product={product} scope={scope} />;
}
