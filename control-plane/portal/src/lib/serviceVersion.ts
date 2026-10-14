/** App version from heartbeat `version` or safe_config.APP_VERSION. */
export function resolveServiceVersion(row: {
  version?: string | null;
  safe_config?: Record<string, unknown> | null;
}): string | null {
  if (row.version && String(row.version).trim() && String(row.version).trim() !== "0.0.0") {
    return String(row.version).trim();
  }
  const sc = row.safe_config;
  if (sc && sc.APP_VERSION != null && String(sc.APP_VERSION).trim()) {
    return String(sc.APP_VERSION).trim();
  }
  return null;
}
