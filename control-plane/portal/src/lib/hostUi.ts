import type { HostListItem } from "../api/client";

export type HostHealth = "healthy" | "warning" | "offline";

const HEALTH_LABELS: Record<HostHealth, string> = {
  healthy: "Healthy",
  warning: "Warning",
  offline: "Offline",
};

export function hostHealth(h: HostListItem): HostHealth {
  if (h.agent_status === "dead") return "offline";
  const sc = h.service_counts;
  if (sc.dead > 0 || sc.missing > 0) return "warning";
  return "healthy";
}

export function hostHealthLabel(h: HostListItem) {
  return HEALTH_LABELS[hostHealth(h)];
}

export function hostEnvironment(h: HostListItem): string | null {
  const env = h.tags?.environment;
  return env != null ? String(env) : null;
}

export function memPercent(metrics: HostListItem["metrics"]): number | null {
  const m = metrics?.memory;
  if (!m?.total_bytes || m.used_bytes == null) return null;
  return Math.round((m.used_bytes / m.total_bytes) * 100);
}

export function memPeakPercent(metrics: HostListItem["metrics"]): number | null {
  if (metrics?.memory_peak_percent != null && Number.isFinite(metrics.memory_peak_percent)) {
    return metrics.memory_peak_percent;
  }
  return memPercent(metrics);
}

export function cpuPeakPercent(metrics: HostListItem["metrics"]): number | null {
  if (metrics?.cpu_peak_percent != null && Number.isFinite(metrics.cpu_peak_percent)) {
    return metrics.cpu_peak_percent;
  }
  return metrics?.cpu_percent ?? null;
}

export function diskPercent(metrics: HostListItem["metrics"]): number | null {
  const disks = metrics?.disk;
  if (!disks?.length) return null;
  const primary = disks[0];
  if (!primary?.total_bytes || primary.used_bytes == null) return null;
  return Math.round((primary.used_bytes / primary.total_bytes) * 100);
}

export function formatRelativeTime(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  const sec = Math.max(0, Math.floor((nowMs - t) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 48) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  return `${day}d ago`;
}
