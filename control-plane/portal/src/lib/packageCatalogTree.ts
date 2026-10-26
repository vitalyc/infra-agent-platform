import type { PackageListItem } from "../api/client";

export type CatalogTagNode = {
  path: string;
  name: string;
  children: CatalogTagNode[];
  packageCount: number;
};

function folderLabel(segment: string): string {
  if (!segment) return segment;
  return segment.charAt(0).toUpperCase() + segment.slice(1);
}

export function packageTags(pkg: PackageListItem): string[] {
  return Array.isArray(pkg.tags) ? pkg.tags.filter(Boolean) : [];
}

export function packageDisplayName(pkg: PackageListItem): string {
  const name = String(pkg.display_name || "").trim();
  return name || pkg.package_key;
}

export function packageDescription(pkg: PackageListItem): string {
  return String(pkg.description || "").trim();
}

export function packageCommandCount(pkg: PackageListItem): number {
  return Array.isArray(pkg.install_entries) ? pkg.install_entries.length : 0;
}

/** Commands-catalog zip whose S3 key matches this install package, if any. */
export function packageKeyForCatalogZip(
  options: {
    package_key?: string | null;
    filename?: string | null;
    catalog_scope?: string | null;
    platform?: string | null;
  }[],
  objectKey: string,
): string {
  const norm = String(objectKey || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!norm.toLowerCase().endsWith(".zip")) return "";
  const hit = options.find((opt) => packageZipFileName(opt) === norm);
  return hit?.package_key ? String(hit.package_key) : "";
}

/** Catalog zip path operators see in S3 Files / commands/: `foo.zip` or `win/foo.zip`. */
export function packageZipFileName(pkg: {
  package_key?: string | null;
  filename?: string | null;
  catalog_scope?: string | null;
  platform?: string | null;
}): string {
  const key = String(pkg.package_key || "").trim();
  const raw = String(pkg.filename || "").trim();
  const base = (raw.replace(/\\/g, "/").split("/").pop() || (key ? `${key}.zip` : "")).trim();
  if (!base) return "";
  if (pkg.catalog_scope === "platform" && pkg.platform) {
    return `${pkg.platform}/${base}`;
  }
  return base;
}

/** Packages whose tag is exactly this folder path (not descendants). */
export function packagesInFolder(packages: PackageListItem[], folderPath: string): PackageListItem[] {
  const path = String(folderPath || "").trim();
  if (!path) return [];
  return packages.filter((pkg) => packageTags(pkg).includes(path));
}

export function packageMatchesCatalogQuery(pkg: PackageListItem, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const parts = [
    packageDisplayName(pkg),
    pkg.package_key,
    packageDescription(pkg),
    packageZipFileName(pkg),
    ...(pkg.install_entries || []),
    ...packageTags(pkg),
  ];
  return parts.some((part) => String(part || "").toLowerCase().includes(q));
}

export function catalogTreeHasPath(tree: CatalogTagNode[], path: string): boolean {
  return tree.some((node) => node.path === path || catalogTreeHasPath(node.children, path));
}

export function firstFolderWithPackages(tree: CatalogTagNode[]): string {
  for (const node of tree) {
    if (node.packageCount > 0) return node.path;
    const nested = firstFolderWithPackages(node.children);
    if (nested) return nested;
  }
  return tree[0]?.path || "";
}

export function buildCatalogTagTree(packages: PackageListItem[]): CatalogTagNode[] {
  const paths = new Set<string>();
  const countByPath = new Map<string, number>();
  for (const pkg of packages) {
    for (const tag of packageTags(pkg)) {
      countByPath.set(tag, (countByPath.get(tag) || 0) + 1);
      const segs = tag.split("/").filter(Boolean);
      for (let i = 1; i <= segs.length; i++) paths.add(segs.slice(0, i).join("/"));
    }
  }

  const nodes = new Map<string, CatalogTagNode>();
  const roots: CatalogTagNode[] = [];

  const sorted = [...paths].sort((a, b) => a.localeCompare(b));
  for (const path of sorted) {
    const segs = path.split("/");
    const node: CatalogTagNode = {
      path,
      name: folderLabel(segs[segs.length - 1] || path),
      children: [],
      packageCount: countByPath.get(path) || 0,
    };
    nodes.set(path, node);
    if (segs.length === 1) {
      roots.push(node);
      continue;
    }
    const parent = nodes.get(segs.slice(0, -1).join("/"));
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  return roots;
}

export function defaultCatalogFolder(tree: CatalogTagNode[]): string {
  const common = tree.find((n) => n.path === "common");
  if (common) return common.path;
  return tree[0]?.path || "";
}
