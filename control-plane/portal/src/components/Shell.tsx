import { NavLink, Outlet } from "react-router-dom";
import type { AuthSession, HostsView, ProductRegistryEntry } from "./api/client";

type ShellProps = {
  session: AuthSession;
  hostViews: HostsView[];
  products: ProductRegistryEntry[];
  onLogout: () => void;
};

export function Shell({ session, hostViews, products, onLogout }: ShellProps) {
  return (
    <div className="flex h-screen overflow-hidden">
      <aside className="w-64 shrink-0 border-r border-white/10 bg-[#070a10] p-3 flex flex-col gap-4">
        <div>
          <div className="text-xs uppercase tracking-widest text-white/40">Operations Portal</div>
          <div className="text-sm font-medium mt-1">{session.user.display_name}</div>
        </div>

        <nav className="flex flex-col gap-1 text-sm">
          <NavLink to="/hosts/all" className={navClass}>
            Hosts
          </NavLink>
          <div className="ml-3 flex flex-col gap-1 border-l border-white/10 pl-2">
            {hostViews.map((view) => (
              <NavLink key={view.id} to={`/hosts/${view.id}`} className={navClass}>
                {view.title}
              </NavLink>
            ))}
          </div>
          <NavLink to="/services" className={navClass}>
            Services
          </NavLink>
          <NavLink to="/logs" className={navClass}>
            Logs
          </NavLink>
          <NavLink to="/jobs" className={navClass}>
            Jobs
          </NavLink>
          <div className="pt-2 text-[10px] uppercase tracking-widest text-white/30">Products</div>
          {products.map((product) => (
            <NavLink key={product.id} to={`/products/${product.id}`} className={navClass}>
              {product.label}
            </NavLink>
          ))}
        </nav>

        <button type="button" className="mt-auto text-xs text-white/50 hover:text-white" onClick={onLogout}>
          Logout
        </button>
      </aside>
      <main className="flex-1 overflow-auto p-5">
        <Outlet />
      </main>
    </div>
  );
}

function navClass({ isActive }: { isActive: boolean }) {
  return `px-2 py-1 rounded ${isActive ? "bg-white/10 text-white" : "text-white/70 hover:bg-white/5"}`;
}
