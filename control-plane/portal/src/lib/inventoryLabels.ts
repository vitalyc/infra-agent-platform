/** Inventory / filter value for hosts or services with no environment or product tag. */
export const UNASSIGNED = "unassigned";

export function normalizeEnvForFilter(environment: string | null | undefined): string {
  const v = environment != null ? String(environment).trim() : "";
  return v || UNASSIGNED;
}

export function normalizeProductForFilter(product: string | null | undefined): string {
  const v = product != null ? String(product).trim() : "";
  return v || UNASSIGNED;
}
