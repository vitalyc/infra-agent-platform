import { useEffect, useRef, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import {
  Bell,
  ChevronDown,
  VolumeX,
  CircleUser,
  FileText,
  Layers,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Server,
  Terminal,
  Zap,
} from "lucide-react";
import type { AuthSession, HostsView, ProductRegistryEntry, ServicesView } from "../api/client";
import { AppHeaderBar } from "./AppHeaderBar";
import { PortalFilterProvider } from "../lib/portalFilters";
import { PageTitleProvider } from "../lib/pageTitle";
import { applyPortalTheme, getStoredPortalTheme, PORTAL_THEMES, type PortalThemeId } from "../lib/theme";
import { cn } from "../lib/statusUi";

type ShellProps = {
  session: AuthSession;
  hostViews: HostsView[];
  serviceViews: ServicesView[];
  products: ProductRegistryEntry[];
  onLogout: () => void;
};

export function Shell({ session, hostViews, serviceViews, products, onLogout }: ShellProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [hostsOpen, setHostsOpen] = useState(true);
  const [servicesOpen, setServicesOpen] = useState(true);
  const [infraOpen, setInfraOpen] = useState(true);
  const [productsOpen, setProductsOpen] = useState(true);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [themeId, setThemeId] = useState<PortalThemeId>(() => getStoredPortalTheme());
  const userMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, []);

  const seedHostViews = hostViews.filter((v) => !v.ownerUserId || v.readOnly);
  const savedHostViews = hostViews.filter((v) => v.ownerUserId && !v.readOnly);
  const seedServiceViews = serviceViews.filter((v) => !v.ownerUserId || v.readOnly);
  const savedServiceViews = serviceViews.filter((v) => v.ownerUserId && !v.readOnly);

  return (
    <PortalFilterProvider>
      <div className="flex h-screen bg-background text-foreground overflow-hidden">
      <aside
        className="flex flex-col border-r border-sidebar-border bg-sidebar transition-all duration-200 shrink-0"
        style={{ width: collapsed ? 52 : 220 }}
      >
        <div
          className={cn(
            "flex items-center border-b border-sidebar-border py-2.5",
            collapsed ? "justify-center px-0" : "px-4 gap-2.5",
          )}
        >
          <div className="w-7 h-7 rounded-md bg-primary/20 border border-primary/30 flex items-center justify-center shrink-0">
            <Zap className="w-4 h-4 text-primary" />
          </div>
          {!collapsed && (
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-sidebar-foreground truncate">Operations</div>
              <div className="text-[10px] font-mono text-muted-foreground">OPS PORTAL</div>
              {session.plane_version ? (
                <div className="text-[9px] font-mono text-muted-foreground/50 truncate" title={`Plane ${session.plane_version}`}>
                  v{session.plane_version}
                </div>
              ) : null}
            </div>
          )}
        </div>

        <nav className="flex-1 overflow-y-auto overflow-x-hidden py-3 px-2 space-y-0.5">
          <SectionHeader collapsed={collapsed} open={infraOpen} onToggle={() => setInfraOpen((v) => !v)} label="Infrastructure" />
          {(infraOpen || collapsed) && (
            <>
              <div>
                <div
                  className={cn(
                    "flex items-center rounded-md transition-all group relative",
                    collapsed ? "justify-center" : "",
                  )}
                >
                  <NavLink
                    to="/hosts/all"
                    title={collapsed ? "Hosts" : undefined}
                    className={({ isActive }) =>
                      cn(
                        "flex-1 flex items-center gap-2.5 px-2.5 py-1.5 text-sm rounded-md transition-all relative",
                        collapsed ? "justify-center px-2" : "",
                        isActive
                          ? "bg-primary/15 text-primary font-medium"
                          : "text-sidebar-foreground/70 hover:text-sidebar-foreground hover:bg-foreground/5",
                      )
                    }
                  >
                    {({ isActive }) => (
                      <>
                        {isActive && (
                          <span className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-4 bg-primary rounded-r" />
                        )}
                        <Server className={cn("shrink-0 w-4 h-4", isActive ? "text-primary" : "text-sidebar-foreground/50")} />
                        {!collapsed && <span className="flex-1 text-left truncate">Hosts</span>}
                      </>
                    )}
                  </NavLink>
                  {!collapsed && (
                    <button
                      type="button"
                      onClick={() => setHostsOpen((v) => !v)}
                      className="px-1.5 py-1.5 text-muted-foreground/40 hover:text-muted-foreground transition-colors"
                    >
                      <ChevronDown className={cn("w-3 h-3 transition-transform", !hostsOpen && "-rotate-90")} />
                    </button>
                  )}
                </div>
                {hostsOpen && !collapsed && (
                  <div className="ml-6 mt-0.5 space-y-0.5 border-l border-border/30 pl-2">
                    {[...seedHostViews, ...savedHostViews].map((view) => (
                      <NavLink
                        key={view.id}
                        to={`/hosts/${view.id}`}
                        className={({ isActive }) =>
                          cn(
                            "w-full text-left px-2 py-1 rounded text-xs transition-all relative block",
                            isActive
                              ? "text-primary font-medium bg-primary/10"
                              : "text-sidebar-foreground/50 hover:text-sidebar-foreground hover:bg-foreground/5",
                          )
                        }
                      >
                        {({ isActive }) => (
                          <>
                            {isActive && (
                              <span className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-3 bg-primary rounded-r" />
                            )}
                            <span>{view.title}</span>
                            {view.ownerUserId && !view.readOnly ? (
                              <span className="ml-1 text-[9px] font-mono text-muted-foreground/40">saved</span>
                            ) : null}
                          </>
                        )}
                      </NavLink>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <div
                  className={cn(
                    "flex items-center rounded-md transition-all group relative",
                    collapsed ? "justify-center" : "",
                  )}
                >
                  <NavLink
                    to="/services/all"
                    title={collapsed ? "Services" : undefined}
                    className={({ isActive }) =>
                      cn(
                        "flex-1 flex items-center gap-2.5 px-2.5 py-1.5 text-sm rounded-md transition-all relative",
                        collapsed ? "justify-center px-2" : "",
                        isActive
                          ? "bg-primary/15 text-primary font-medium"
                          : "text-sidebar-foreground/70 hover:text-sidebar-foreground hover:bg-foreground/5",
                      )
                    }
                  >
                    {({ isActive }) => (
                      <>
                        {isActive && (
                          <span className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-4 bg-primary rounded-r" />
                        )}
                        <Layers className={cn("shrink-0 w-4 h-4", isActive ? "text-primary" : "text-sidebar-foreground/50")} />
                        {!collapsed && <span className="flex-1 text-left truncate">Services</span>}
                      </>
                    )}
                  </NavLink>
                  {!collapsed && (
                    <button
                      type="button"
                      onClick={() => setServicesOpen((v) => !v)}
                      className="px-1.5 py-1.5 text-muted-foreground/40 hover:text-muted-foreground transition-colors"
                    >
                      <ChevronDown className={cn("w-3 h-3 transition-transform", !servicesOpen && "-rotate-90")} />
                    </button>
                  )}
                </div>
                {servicesOpen && !collapsed && (
                  <div className="ml-6 mt-0.5 space-y-0.5 border-l border-border/30 pl-2">
                    {[...seedServiceViews, ...savedServiceViews].map((view) => (
                      <NavLink
                        key={view.id}
                        to={`/services/${view.id}`}
                        className={({ isActive }) =>
                          cn(
                            "w-full text-left px-2 py-1 rounded text-xs transition-all relative block",
                            isActive
                              ? "text-primary font-medium bg-primary/10"
                              : "text-sidebar-foreground/50 hover:text-sidebar-foreground hover:bg-foreground/5",
                          )
                        }
                      >
                        {({ isActive }) => (
                          <>
                            {isActive && (
                              <span className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-3 bg-primary rounded-r" />
                            )}
                            <span>{view.title}</span>
                            {view.ownerUserId && !view.readOnly ? (
                              <span className="ml-1 text-[9px] font-mono text-muted-foreground/40">saved</span>
                            ) : null}
                          </>
                        )}
                      </NavLink>
                    ))}
                  </div>
                )}
              </div>
              <NavItem to="/alerts" icon={Bell} label="Alerts" collapsed={collapsed} />
              <NavItem to="/sleep" icon={VolumeX} label="Quiet Mode" collapsed={collapsed} />
              <NavItem to="/logs" icon={FileText} label="Logs" collapsed={collapsed} />
              <NavItem to="/jobs" icon={Terminal} label="Jobs" collapsed={collapsed} />
              <NavItem to="/injecto/install" icon={Layers} label="Script Maker" collapsed={collapsed} />
            </>
          )}

          {products.length > 0 && (
            <>
              <SectionHeader
                collapsed={collapsed}
                open={productsOpen}
                onToggle={() => setProductsOpen((v) => !v)}
                label="Products"
              />
              {(productsOpen || collapsed) &&
                products.map((product) => (
                  <NavItem
                    key={product.id}
                    to={`/products/${product.id}`}
                    icon={Zap}
                    label={product.label}
                    collapsed={collapsed}
                  />
                ))}
            </>
          )}
        </nav>

        <div className="border-t border-sidebar-border p-2 space-y-2">
          <div ref={userMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setUserMenuOpen((open) => !open)}
              title={collapsed ? session.user.display_name : undefined}
              className={cn(
                "w-full flex items-center gap-2.5 px-2 py-2 rounded-md transition-all text-left",
                "text-sidebar-foreground hover:bg-foreground/5",
                userMenuOpen && "bg-foreground/5",
                collapsed ? "justify-center" : "",
              )}
            >
              <div className="w-7 h-7 rounded-full bg-primary/20 border border-primary/30 flex items-center justify-center shrink-0">
                <CircleUser className="w-4 h-4 text-primary" />
              </div>
              {!collapsed && (
                <>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-medium truncate">{session.user.display_name}</div>
                    <div className="text-[10px] text-muted-foreground/60 truncate">{session.user.email || "Operator"}</div>
                  </div>
                  <ChevronDown
                    className={cn(
                      "w-3.5 h-3.5 shrink-0 text-muted-foreground/50 transition-transform",
                      userMenuOpen && "rotate-180",
                    )}
                  />
                </>
              )}
            </button>
            {userMenuOpen && (
              <div
                className={cn(
                  "absolute z-50 bg-card border border-border rounded-lg shadow-xl py-1 min-w-[10rem]",
                  collapsed ? "left-full bottom-0 ml-2" : "left-0 right-0 bottom-full mb-1",
                )}
              >
                <div className="px-2 py-2 border-b border-border max-h-64 overflow-y-auto">
                  <div className="px-1 text-[10px] uppercase tracking-widest text-muted-foreground mb-1.5">Theme</div>
                  {(["dark", "light"] as const).map((group) => (
                    <div key={group} className="mb-1.5">
                      <div className="px-1 py-0.5 text-[9px] uppercase tracking-wider text-muted-foreground/70">
                        {group}
                      </div>
                      {PORTAL_THEMES.filter((t) => t.group === group).map((theme) => (
                        <button
                          key={theme.id}
                          type="button"
                          onClick={() => {
                            applyPortalTheme(theme.id);
                            setThemeId(theme.id);
                          }}
                          className={cn(
                            "w-full text-left px-2 py-1.5 rounded text-xs transition-colors",
                            themeId === theme.id
                              ? "bg-primary/15 text-primary font-medium"
                              : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                          )}
                        >
                          {theme.label}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    onLogout();
                  }}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-red-400 hover:bg-muted/40 hover:text-red-300 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5 shrink-0" />
                  Logout
                </button>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className={cn(
              "w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-muted-foreground/60 hover:text-muted-foreground hover:bg-foreground/5 text-sm transition-all",
              collapsed ? "justify-center" : "",
            )}
          >
            {collapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4 shrink-0" />}
            {!collapsed && <span className="text-xs">Collapse</span>}
          </button>
        </div>
      </aside>

      <main className="flex-1 flex flex-col min-w-0 overflow-hidden bg-background">
        <PageTitleProvider>
          <AppHeaderBar />
          <div className="flex-1 overflow-auto p-5 min-w-0">
            <Outlet />
          </div>
        </PageTitleProvider>
      </main>
      </div>
    </PortalFilterProvider>
  );
}

function SectionHeader({
  label,
  open,
  onToggle,
  collapsed,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
  collapsed: boolean;
}) {
  if (collapsed) return <div className="h-2" />;
  return (
    <button
      type="button"
      onClick={onToggle}
      className="w-full flex items-center justify-between px-2 py-1 mb-0.5 group pt-2"
    >
      <span className="text-[10px] font-mono uppercase tracking-widest text-muted-foreground/60 group-hover:text-muted-foreground/80 transition-colors">
        {label}
      </span>
      <ChevronDown className={cn("w-3 h-3 text-muted-foreground/40 transition-transform", !open && "-rotate-90")} />
    </button>
  );
}

function NavItem({
  to,
  icon: Icon,
  label,
  collapsed,
}: {
  to: string;
  icon: typeof Server;
  label: string;
  collapsed: boolean;
}) {
  return (
    <NavLink
      to={to}
      title={collapsed ? label : undefined}
      className={({ isActive }) =>
        cn(
          "flex items-center gap-2.5 px-2.5 py-1.5 text-sm rounded-md transition-all relative",
          collapsed ? "justify-center px-2" : "",
          isActive
            ? "bg-primary/15 text-primary font-medium"
            : "text-sidebar-foreground/70 hover:text-sidebar-foreground hover:bg-foreground/5",
        )
      }
    >
      {({ isActive }) => (
        <>
          {isActive && (
            <span className="absolute left-0 top-1/2 -translate-y-1/2 w-0.5 h-4 bg-primary rounded-r" />
          )}
          <Icon className={cn("shrink-0 w-4 h-4", isActive ? "text-primary" : "text-sidebar-foreground/50")} />
          {!collapsed && <span className="truncate">{label}</span>}
        </>
      )}
    </NavLink>
  );
}
