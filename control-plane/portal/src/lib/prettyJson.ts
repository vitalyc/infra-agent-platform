export function prettyOrDash(v: unknown): string {
  if (v == null || v === "") return "—";
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}
