export type EnvFilterColors = {
  text: string;
  activeBg: string;
  activeBorder: string;
  activeText: string;
};

const ENV_STYLES: Record<string, { badge: string; filter: EnvFilterColors }> = {
  prod: {
    badge: "bg-violet-950/60 text-violet-300 border-violet-800/40",
    filter: {
      text: "text-violet-400",
      activeBg: "bg-violet-950/70",
      activeBorder: "border-violet-600/60",
      activeText: "text-violet-200",
    },
  },
  staging: {
    badge: "bg-cyan-950/60 text-cyan-300 border-cyan-800/40",
    filter: {
      text: "text-cyan-400",
      activeBg: "bg-cyan-950/70",
      activeBorder: "border-cyan-600/60",
      activeText: "text-cyan-200",
    },
  },
  dev: {
    badge: "bg-emerald-950/60 text-emerald-300 border-emerald-800/40",
    filter: {
      text: "text-emerald-400",
      activeBg: "bg-emerald-950/70",
      activeBorder: "border-emerald-600/60",
      activeText: "text-emerald-200",
    },
  },
  unassigned: {
    badge: "bg-slate-800/60 text-slate-400 border-slate-700/40",
    filter: {
      text: "text-slate-400",
      activeBg: "bg-slate-800/70",
      activeBorder: "border-slate-600/60",
      activeText: "text-slate-200",
    },
  },
};

const DEFAULT_BADGE = "bg-slate-800/60 text-slate-300 border-slate-700/40";
const DEFAULT_FILTER: EnvFilterColors = {
  text: "text-slate-400",
  activeBg: "bg-slate-800/70",
  activeBorder: "border-slate-600/60",
  activeText: "text-slate-200",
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
