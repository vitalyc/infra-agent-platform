export function compactJson(value: unknown, maxLen = 48): string {
  if (value == null) return "—";
  if (typeof value === "object" && !Array.isArray(value) && Object.keys(value as object).length === 0) {
    return "—";
  }
  if (Array.isArray(value) && value.length === 0) return "—";
  const s = JSON.stringify(value);
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

export function pathList(paths: string[] | undefined, max = 2): string {
  if (!paths?.length) return "—";
  if (paths.length <= max) return paths.join(", ");
  return `${paths.slice(0, max).join(", ")} +${paths.length - max}`;
}

export function tagPairs(tags: Record<string, unknown> | undefined): string {
  if (!tags || typeof tags !== "object") return "—";
  const entries = Object.entries(tags).filter(([, v]) => v != null && String(v).trim());
  if (!entries.length) return "—";
  return entries.map(([k, v]) => `${k}=${v}`).join(", ");
}

export function logTargetsSummary(targets: unknown[] | undefined): string {
  if (!targets?.length) return "—";
  const first = targets[0];
  const hint =
    first && typeof first === "object" && first !== null && "value" in first
      ? String((first as { value?: unknown }).value || "")
      : typeof first === "string"
        ? first
        : "";
  const base = `${targets.length} target${targets.length === 1 ? "" : "s"}`;
  if (!hint) return base;
  const short = hint.length > 28 ? `${hint.slice(0, 25)}…` : hint;
  return `${base}: ${short}`;
}
