export const PORTAL_THEME_STORAGE_KEY = "portal.theme";

export const PORTAL_THEMES = [
  { id: "gather-ops", label: "OPS (blue-black)", group: "dark" },
  { id: "shadcn-neutral", label: "Neutral gray", group: "dark" },
  { id: "white-blue", label: "White-blue", group: "light" },
  { id: "white-gray", label: "White-gray", group: "light" },
] as const;

export type PortalThemeId = (typeof PORTAL_THEMES)[number]["id"];

const THEME_IDS = new Set<string>(PORTAL_THEMES.map((t) => t.id));

const DARK_THEME_IDS = new Set<PortalThemeId>(
  PORTAL_THEMES.filter((t) => t.group === "dark").map((t) => t.id),
);

export function isPortalThemeId(value: string | null | undefined): value is PortalThemeId {
  return typeof value === "string" && THEME_IDS.has(value);
}

export function isDarkPortalTheme(themeId: PortalThemeId) {
  return DARK_THEME_IDS.has(themeId);
}

export function getStoredPortalTheme(): PortalThemeId {
  try {
    const stored = localStorage.getItem(PORTAL_THEME_STORAGE_KEY);
    return isPortalThemeId(stored) ? stored : "shadcn-neutral";
  } catch {
    return "shadcn-neutral";
  }
}

export function applyPortalTheme(themeId: PortalThemeId) {
  document.documentElement.setAttribute("data-theme", themeId);
  document.documentElement.classList.toggle("dark", isDarkPortalTheme(themeId));
  try {
    localStorage.setItem(PORTAL_THEME_STORAGE_KEY, themeId);
  } catch {
    // ignore private browsing / quota errors
  }
}

export function initPortalTheme() {
  applyPortalTheme(getStoredPortalTheme());
}
