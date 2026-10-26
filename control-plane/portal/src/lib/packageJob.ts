import {
  createPackageJob,
  fetchPackageArtifactMeta,
  fetchPackageCommands,
  fetchPackages,
  type PackageArtifactMeta,
  type PackageCommand,
  type PackageListItem,
} from "../api/client";

export type PackageCommandOption = {
  package_key: string;
  platform: string;
  catalog_scope: string;
  artifact_path_suffix_template: string;
  command_ref: string;
  entry_relative_path: string;
  package_version: string | null;
  sha256: string;
  size_bytes: number | null;
  disruptive: boolean;
  /** Zip path under commands/, when the list item has one. */
  filename?: string | null;
  display_name?: string;
  approval_title?: string | null;
  approval_description?: string | null;
};

export function formatPackageVersionLabel(version: string | null | undefined): string {
  const v = String(version || "").trim();
  return v ? ` (v${v})` : "";
}

export function formatPackageCommandOptionLabel(row: PackageCommandOption): string {
  return `${row.command_ref}${formatPackageVersionLabel(row.package_version)} ← ${row.entry_relative_path}`;
}

export function formatPackageListItemLabel(pkg: PackageListItem): string {
  const title = String(pkg.display_name || "").trim() || pkg.package_key;
  const version = formatPackageVersionLabel(pkg.package_version);
  return `${title}${version}`;
}

export function entryKindFromPath(rel: string): string {
  const dot = rel.lastIndexOf(".");
  const ext = dot >= 0 ? rel.slice(dot).toLowerCase() : "";
  if (ext === ".bat" || ext === ".cmd") return "bat_cmd";
  if (ext === ".sh" || ext === ".bash") return "shell";
  if (ext === ".ps1") return "powershell";
  return "exe";
}

function buildArtifactUrlSuffixTemplate(choice: PackageCommandOption, hostPlatform: string): string {
  if (choice.artifact_path_suffix_template) {
    return choice.artifact_path_suffix_template;
  }
  if (choice.catalog_scope === "platform") {
    const plat = choice.platform || hostPlatform;
    return (
      `/api/v1/agents/{agent_id}/command-bundles/` +
      `${encodeURIComponent(plat)}/${encodeURIComponent(choice.package_key)}.zip`
    );
  }
  return `/api/v1/agents/{agent_id}/command-bundles/${encodeURIComponent(choice.package_key)}.zip`;
}

/** Single-host jobs resolve {agent_id}; multi-host jobs keep the placeholder — control-plane fills it per fanned-out job. */
function buildArtifactUrlForJob(
  hosts: string[],
  choice: PackageCommandOption,
  hostPlatform: string,
): string {
  const base = window.location.origin;
  const suffix = buildArtifactUrlSuffixTemplate(choice, hostPlatform);
  if (hosts.length === 1) {
    return base + suffix.replace("{agent_id}", encodeURIComponent(hosts[0]));
  }
  return base + suffix;
}

function resolvePackageVersion(
  pkg: PackageListItem,
  commands: PackageCommandsResponseLike,
  artifact: PackageArtifactMeta,
): string | null {
  const fromCommands = String(commands.package_version || "").trim();
  if (fromCommands) return fromCommands;
  const fromArtifact = String(artifact.package_version || "").trim();
  if (fromArtifact) return fromArtifact;
  const fromList = String(pkg.package_version || "").trim();
  return fromList || null;
}

type PackageCommandsResponseLike = {
  package_version?: string | null;
};

function commandOptionsFromPackage(
  pkg: PackageListItem,
  catalogPlatform: string | null,
  cdata: PackageCommandsResponseLike & { commands?: PackageCommand[] },
  mdata: PackageArtifactMeta,
): PackageCommandOption[] {
  const key = String(pkg.package_key);
  const pkgPlatform = String(pkg.platform || catalogPlatform || "");
  const packageVersion = resolvePackageVersion(pkg, cdata, mdata);
  const cmds = Array.isArray(cdata.commands) ? cdata.commands : [];
  const rows: PackageCommandOption[] = [];
  for (const cmd of cmds) {
    if (!cmd?.command_ref || !cmd.entry_relative_path) continue;
    rows.push({
      package_key: key,
      platform: pkgPlatform,
      catalog_scope: String(mdata.catalog_scope || pkg.catalog_scope || "cross_platform"),
      artifact_path_suffix_template: mdata.artifact_path_suffix_template
        ? String(mdata.artifact_path_suffix_template)
        : "",
      command_ref: String(cmd.command_ref),
      entry_relative_path: String(cmd.entry_relative_path),
      package_version: packageVersion,
      sha256: String(mdata.sha256 || ""),
      size_bytes: mdata.size_bytes != null ? Number(mdata.size_bytes) : null,
      disruptive: Boolean(cmd.disruptive),
      filename: pkg.filename ? String(pkg.filename) : null,
      display_name: cmd.display_name ? String(cmd.display_name) : undefined,
      approval_title: cmd.approval_title ? String(cmd.approval_title) : null,
      approval_description: cmd.approval_description ? String(cmd.approval_description) : null,
    });
  }
  return rows;
}

export async function loadCatalogPackages(
  agentId: string,
  hostPlatform: string,
): Promise<{
  catalogPlatform: string | null;
  packages: PackageListItem[];
}> {
  const pdata = await fetchPackages(agentId);
  const catalogPlatform = pdata.platform || hostPlatform || null;
  const packages = Array.isArray(pdata.packages) ? pdata.packages : [];
  return {
    catalogPlatform,
    packages: packages.filter((p) => p && p.kind === "zip" && p.package_key),
  };
}

export async function loadPackageCommandOptionsForPackage(opts: {
  pkg: PackageListItem;
  catalogPlatform: string | null;
  agentId: string;
}): Promise<PackageCommandOption[]> {
  const { pkg, catalogPlatform, agentId } = opts;
  const key = String(pkg.package_key);
  const [cdata, mdata] = await Promise.all([
    fetchPackageCommands(key, catalogPlatform, agentId),
    fetchPackageArtifactMeta(key, catalogPlatform, agentId),
  ]);
  return commandOptionsFromPackage(pkg, catalogPlatform, cdata, mdata);
}

export async function loadPackageCommandOptions(
  agentId: string,
  hostPlatform: string,
): Promise<{
  catalogPlatform: string | null;
  packages: PackageListItem[];
  options: PackageCommandOption[];
}> {
  const { catalogPlatform, packages: zipPackages } = await loadCatalogPackages(agentId, hostPlatform);
  const rows: PackageCommandOption[] = [];
  for (const p of zipPackages) {
    const options = await loadPackageCommandOptionsForPackage({
      pkg: p,
      catalogPlatform,
      agentId,
    });
    rows.push(...options);
  }

  return { catalogPlatform, packages: zipPackages, options: rows };
}

export async function queuePackageCommandJob(opts: {
  hosts: string[];
  hostPlatform: string;
  choice: PackageCommandOption;
  requireUserApproval: boolean;
}): Promise<{ job_id: string; job_ids: string[]; batch_id: string | null }> {
  const { hosts, hostPlatform, choice, requireUserApproval } = opts;
  const agentIds = hosts.map((h) => String(h || "").trim()).filter(Boolean);
  if (!agentIds.length) throw new Error("No target hosts selected.");
  const artifactUrl = buildArtifactUrlForJob(agentIds, choice, hostPlatform);
  const packageVersion = choice.package_version ? String(choice.package_version).trim() : null;
  const approvalTitle =
    (choice.approval_title && String(choice.approval_title).trim()) ||
    (choice.display_name && String(choice.display_name).trim()) ||
    choice.command_ref;
  const approvalDescription =
    choice.approval_description && String(choice.approval_description).trim()
      ? String(choice.approval_description).trim()
      : null;
  const body = {
    type: "package_command",
    targets: { agent_ids: agentIds },
    command_ref: choice.command_ref,
    package_version: packageVersion,
    package: {
      package_key: choice.package_key,
      package_version: packageVersion,
      artifact: {
        kind: "zip",
        url: artifactUrl,
        sha256: choice.sha256,
        size_bytes: Number.isFinite(choice.size_bytes) ? choice.size_bytes : null,
      },
    },
    entry: {
      relative_path: choice.entry_relative_path,
      kind: entryKindFromPath(choice.entry_relative_path),
    },
    policy: requireUserApproval
      ? {
          require_user_approval: true,
          // Agent-ui wait is separate from timeout_seconds (download+run budget starts after approve).
          user_approval_timeout_seconds: 600,
          user_approval_auto_accept_on_timeout: true,
          user_approval_prompt: {
            title: approvalTitle,
            ...(approvalDescription ? { description: approvalDescription } : {}),
          },
        }
      : { require_user_approval: false },
    // Download + install (e.g. npm ci) — not including agent-ui approval wait.
    timeout_seconds: 3600,
    disruptive: Boolean(choice.disruptive),
  };
  const result = await createPackageJob(body);
  const jobId = String(result.job_id || "");
  const jobIds = Array.isArray(result.job_ids) && result.job_ids.length
    ? result.job_ids.map((id) => String(id))
    : jobId
      ? [jobId]
      : [];
  return {
    job_id: jobId,
    job_ids: jobIds,
    batch_id: result.batch_id ? String(result.batch_id) : null,
  };
}

/** True when agent-ui (interactive Approve/Defer/Reject) is expected on the host. */
export function isWindowsHostPlatform(platform: string): boolean {
  const p = String(platform || "").trim().toLowerCase();
  return p === "win" || p === "windows" || p === "win32";
}

/** Queue restart-host for one host. */
export async function queueRestartHostJob(opts: {
  agentId: string;
  hostPlatform: string;
  /** Defaults to true on Windows (agent-ui Approve/Defer/Reject); false on Linux/headless. */
  requireUserApproval?: boolean;
}): Promise<string> {
  const agentId = String(opts.agentId || "").trim();
  if (!agentId) throw new Error("No target host.");
  const hostPlatform = String(opts.hostPlatform || "").trim();
  const { packages, catalogPlatform } = await loadCatalogPackages(agentId, hostPlatform);
  const pkg = packages.find((p) => p.package_key === "restart-host");
  if (!pkg) {
    throw new Error("restart-host package is not available for this host OS. Build and upload commands/restart-host.zip.");
  }
  const options = await loadPackageCommandOptionsForPackage({
    pkg,
    catalogPlatform,
    agentId,
  });
  const choice = options.find(
    (o) => o.command_ref === "restart-host/windows" || o.command_ref === "restart-host/linux",
  );
  if (!choice?.sha256) {
    throw new Error("restart-host package is not available for this host OS. Build and upload commands/restart-host.zip.");
  }
  // Windows interactive hosts must gate reboot in agent-ui; omitting the flag used to
  // Boolean(undefined) → false and schedule shutdown.exe immediately (empty UI + OS sign-out dialog).
  const requireUserApproval =
    opts.requireUserApproval != null
      ? Boolean(opts.requireUserApproval)
      : isWindowsHostPlatform(hostPlatform);
  return queuePackageCommandJob({
    hosts: [agentId],
    hostPlatform,
    choice,
    requireUserApproval,
  }).then((result) => result.job_id);
}

export type { PackageArtifactMeta };
