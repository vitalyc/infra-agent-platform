const DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function dayLabel(day: number) {
  return DAY_LABELS[day - 1] || String(day);
}

export function formatHmUtc(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  return `${hours}:${minutes} UTC`;
}

export function formatAbsoluteUtc(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatRemaining(iso: string, nowMs = Date.now()) {
  const ms = Date.parse(iso) - nowMs;
  if (!Number.isFinite(ms) || ms <= 0) return "0m";
  const totalMin = Math.ceil(ms / 60000);
  const hours = Math.floor(totalMin / 60);
  const minutes = totalMin % 60;
  if (hours <= 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

export function formatSleepUntil(iso: string, nowMs = Date.now()) {
  return `until ${formatAbsoluteUtc(iso)} UTC (${formatRemaining(iso, nowMs)})`;
}

/** Minutes from midnight for `HH:mm`. */
export function minutesOfDay(value: string) {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export type SleepSegment = { day: number; startMin: number; endMin: number };

/** A window that crosses midnight is two bars: evening on the start day, morning on the next. */
export function sleepSegments(days: number[], sleepAt: string, wakeAt: string): SleepSegment[] {
  const start = minutesOfDay(sleepAt);
  const end = minutesOfDay(wakeAt);
  if (start == null || end == null || start === end) return [];
  const out: SleepSegment[] = [];
  for (const day of days) {
    if (end > start) {
      out.push({ day, startMin: start, endMin: end });
      continue;
    }
    out.push({ day, startMin: start, endMin: 24 * 60 });
    const next = day === 7 ? 1 : day + 1;
    out.push({ day: next, startMin: 0, endMin: end });
  }
  return out;
}
