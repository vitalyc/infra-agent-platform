import { type ClassValue, clsx } from "clsx";

export function cn(...inputs: ClassValue[]) {
  return clsx(inputs);
}

/** Light + dark Tailwind classes. Dark side must use literal `dark:` prefixes so Tailwind can scan them at build time. */
export function dualTheme(light: string, dark: string): string {
  return `${light} ${dark}`;
}

export const destructiveButtonClass = dualTheme(
  "border bg-red-50 border-red-300 text-red-700 hover:bg-red-100",
  "dark:border dark:bg-red-950/40 dark:border-red-800/40 dark:text-red-400 dark:hover:bg-red-950/60",
);

export const destructiveButtonDisabledClass = dualTheme(
  "border bg-red-50 border-red-200 text-red-500/50 cursor-not-allowed",
  "dark:border dark:bg-red-950/40 dark:border-red-800/40 dark:text-red-400/50 dark:cursor-not-allowed",
);

export const destructiveConfirmButtonClass = dualTheme(
  "border bg-red-600 border-red-700 text-white hover:bg-red-700",
  "dark:border dark:bg-red-950/60 dark:border-red-800/50 dark:text-red-300 dark:hover:bg-red-950/80",
);

const STATUS_LABEL: Record<string, string> = {
  healthy: "Healthy",
  warning: "Warning",
  offline: "Offline",
  live: "Healthy",
  dead: "Offline",
  sleeping: "Sleeping",
};

const STATUS_BADGE: Record<string, string> = {
  healthy: dualTheme(
    "bg-emerald-100 text-emerald-800 border-emerald-300",
    "dark:bg-emerald-950/60 dark:text-emerald-400 dark:border-emerald-800/40",
  ),
  live: dualTheme(
    "bg-emerald-100 text-emerald-800 border-emerald-300",
    "dark:bg-emerald-950/60 dark:text-emerald-400 dark:border-emerald-800/40",
  ),
  success: dualTheme(
    "bg-emerald-100 text-emerald-800 border-emerald-300",
    "dark:bg-emerald-950/60 dark:text-emerald-400 dark:border-emerald-800/40",
  ),
  succeeded: dualTheme(
    "bg-emerald-100 text-emerald-800 border-emerald-300",
    "dark:bg-emerald-950/60 dark:text-emerald-400 dark:border-emerald-800/40",
  ),
  warning: dualTheme(
    "bg-amber-100 text-amber-900 border-amber-300",
    "dark:bg-amber-950/60 dark:text-amber-400 dark:border-amber-800/40",
  ),
  missing: dualTheme(
    "bg-amber-100 text-amber-900 border-amber-300",
    "dark:bg-amber-950/60 dark:text-amber-400 dark:border-amber-800/40",
  ),
  awaiting_user: dualTheme(
    "bg-amber-100 text-amber-900 border-amber-300",
    "dark:bg-amber-950/60 dark:text-amber-400 dark:border-amber-800/40",
  ),
  critical: dualTheme(
    "bg-red-100 text-red-800 border-red-300",
    "dark:bg-red-950/60 dark:text-red-400 dark:border-red-800/40",
  ),
  dead: dualTheme(
    "bg-red-100 text-red-800 border-red-300",
    "dark:bg-red-950/60 dark:text-red-400 dark:border-red-800/40",
  ),
  failed: dualTheme(
    "bg-red-100 text-red-800 border-red-300",
    "dark:bg-red-950/60 dark:text-red-400 dark:border-red-800/40",
  ),
  offline: dualTheme(
    "bg-slate-100 text-slate-700 border-slate-300",
    "dark:bg-slate-800/60 dark:text-slate-400 dark:border-slate-700/40",
  ),
  running: dualTheme(
    "bg-sky-100 text-sky-800 border-sky-300",
    "dark:bg-sky-950/60 dark:text-sky-400 dark:border-sky-800/40",
  ),
  downloading: dualTheme(
    "bg-sky-100 text-sky-800 border-sky-300",
    "dark:bg-sky-950/60 dark:text-sky-400 dark:border-sky-800/40",
  ),
  sleeping: dualTheme(
    "bg-indigo-100 text-indigo-800 border-indigo-300",
    "dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800/40",
  ),
};

const STATUS_BADGE_DEFAULT = dualTheme(
  "bg-slate-100 text-slate-700 border-slate-300",
  "dark:bg-slate-800/60 dark:text-slate-400 dark:border-slate-700/40",
);

export function statusLabel(status: string) {
  const s = String(status || "").toLowerCase();
  return STATUS_LABEL[s] ?? status;
}

const STATUS_DOT: Record<string, string> = {
  healthy: "bg-emerald-600 dark:bg-emerald-400",
  offline: "bg-slate-500",
  live: "bg-emerald-600 dark:bg-emerald-400",
  succeeded: "bg-emerald-600 dark:bg-emerald-400",
  warning: "bg-amber-600 dark:bg-amber-400",
  missing: "bg-amber-600 dark:bg-amber-400",
  critical: "bg-red-600 dark:bg-red-500",
  dead: "bg-red-600 dark:bg-red-500",
  failed: "bg-red-600 dark:bg-red-500",
  running: "bg-sky-600 dark:bg-sky-400",
  sleeping: "bg-indigo-600 dark:bg-indigo-300",
};

export function statusBadgeClass(status: string) {
  const s = String(status || "").toLowerCase();
  return STATUS_BADGE[s] ?? STATUS_BADGE_DEFAULT;
}

export function statusDotClass(status: string) {
  const s = String(status || "").toLowerCase();
  return STATUS_DOT[s] ?? "bg-slate-500";
}

export function metricBarColor(value: number, warn = 70, crit = 90) {
  if (value >= crit) return "bg-red-500";
  if (value >= warn) return "bg-amber-400";
  return "bg-emerald-500";
}
