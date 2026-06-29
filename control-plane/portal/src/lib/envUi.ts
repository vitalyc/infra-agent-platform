import { dualTheme } from "./statusUi";

export type EnvFilterColors = {
  text: string;
  activeBg: string;
  activeBorder: string;
  activeText: string;
};

const ENV_STYLES: Record<string, { badge: string; filter: EnvFilterColors }> = {
  prod: {
    badge: dualTheme(
      "bg-violet-100 text-violet-800 border-violet-300",
      "dark:bg-violet-950/60 dark:text-violet-300 dark:border-violet-800/40",
    ),
    filter: {
      text: dualTheme("text-violet-700", "dark:text-violet-400"),
      activeBg: dualTheme("bg-violet-100", "dark:bg-violet-950/70"),
      activeBorder: dualTheme("border-violet-400", "dark:border-violet-600/60"),
      activeText: dualTheme("text-violet-900", "dark:text-violet-200"),
    },
  },
  staging: {
    badge: dualTheme(
      "bg-cyan-100 text-cyan-800 border-cyan-300",
      "dark:bg-cyan-950/60 dark:text-cyan-300 dark:border-cyan-800/40",
    ),
    filter: {
      text: dualTheme("text-cyan-700", "dark:text-cyan-400"),
      activeBg: dualTheme("bg-cyan-100", "dark:bg-cyan-950/70"),
      activeBorder: dualTheme("border-cyan-400", "dark:border-cyan-600/60"),
      activeText: dualTheme("text-cyan-900", "dark:text-cyan-200"),
    },
  },
  dev: {
    badge: dualTheme(
      "bg-emerald-100 text-emerald-800 border-emerald-300",
      "dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/40",
    ),
    filter: {
      text: dualTheme("text-emerald-700", "dark:text-emerald-400"),
      activeBg: dualTheme("bg-emerald-100", "dark:bg-emerald-950/70"),
      activeBorder: dualTheme("border-emerald-400", "dark:border-emerald-600/60"),
      activeText: dualTheme("text-emerald-900", "dark:text-emerald-200"),
    },
  },
  unassigned: {
    badge: dualTheme(
      "bg-slate-100 text-slate-700 border-slate-300",
      "dark:bg-slate-800/60 dark:text-slate-400 dark:border-slate-700/40",
    ),
    filter: {
      text: dualTheme("text-slate-600", "dark:text-slate-400"),
      activeBg: dualTheme("bg-slate-100", "dark:bg-slate-800/70"),
      activeBorder: dualTheme("border-slate-400", "dark:border-slate-600/60"),
      activeText: dualTheme("text-slate-800", "dark:text-slate-200"),
    },
  },
};

const DEFAULT_BADGE = dualTheme(
  "bg-slate-100 text-slate-700 border-slate-300",
  "dark:bg-slate-800/60 dark:text-slate-300 dark:border-slate-700/40",
);

const DEFAULT_FILTER: EnvFilterColors = {
  text: dualTheme("text-slate-600", "dark:text-slate-400"),
  activeBg: dualTheme("bg-slate-100", "dark:bg-slate-800/70"),
  activeBorder: dualTheme("border-slate-400", "dark:border-slate-600/60"),
  activeText: dualTheme("text-slate-800", "dark:text-slate-200"),
};

/** Normalize environment labels to a shared color key (Gather UI: prod, staging). */
export function envColorKey(env: string): string {
  const e = env.toLowerCase().trim();
  if (e === "production" || e === "prod") return "prod";
  if (e === "staging" || e === "stage") return "staging";
  if (e === "development" || e === "dev") return "dev";
  return e;
}

export function envBadgeClassName(env: string): string {
  return ENV_STYLES[envColorKey(env)]?.badge ?? DEFAULT_BADGE;
}

export function envFilterChipColors(env: string): EnvFilterColors {
  return ENV_STYLES[envColorKey(env)]?.filter ?? DEFAULT_FILTER;
}
