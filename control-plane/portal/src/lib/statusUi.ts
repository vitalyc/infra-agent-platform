import { type ClassValue, clsx } from "clsx";

export function cn(...inputs: ClassValue[]) {
  return clsx(inputs);
}

const STATUS_LABEL: Record<string, string> = {
  healthy: "Healthy",
  warning: "Warning",
  offline: "Offline",
  live: "Healthy",
  dead: "Offline",
};

const STATUS_BADGE: Record<string, string> = {
  healthy: "bg-emerald-950/60 text-emerald-400 border-emerald-800/40",
  live: "bg-emerald-950/60 text-emerald-400 border-emerald-800/40",
  success: "bg-emerald-950/60 text-emerald-400 border-emerald-800/40",
  succeeded: "bg-emerald-950/60 text-emerald-400 border-emerald-800/40",
  warning: "bg-amber-950/60 text-amber-400 border-amber-800/40",
  missing: "bg-amber-950/60 text-amber-400 border-amber-800/40",
  awaiting_user: "bg-amber-950/60 text-amber-400 border-amber-800/40",
  critical: "bg-red-950/60 text-red-400 border-red-800/40",
  dead: "bg-red-950/60 text-red-400 border-red-800/40",
  failed: "bg-red-950/60 text-red-400 border-red-800/40",
  offline: "bg-slate-800/60 text-slate-400 border-slate-700/40",
  running: "bg-sky-950/60 text-sky-400 border-sky-800/40",
  downloading: "bg-sky-950/60 text-sky-400 border-sky-800/40",
};

export function statusLabel(status: string) {
  const s = String(status || "").toLowerCase();
  return STATUS_LABEL[s] ?? status;
}

const STATUS_DOT: Record<string, string> = {
  healthy: "bg-emerald-400",
  offline: "bg-slate-500",
  live: "bg-emerald-400",
  succeeded: "bg-emerald-400",
  warning: "bg-amber-400",
  missing: "bg-amber-400",
  critical: "bg-red-500",
  dead: "bg-red-500",
  failed: "bg-red-500",
  running: "bg-sky-400",
};

export function statusBadgeClass(status: string) {
  const s = String(status || "").toLowerCase();
  return STATUS_BADGE[s] ?? "bg-slate-800/60 text-slate-400 border-slate-700/40";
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
