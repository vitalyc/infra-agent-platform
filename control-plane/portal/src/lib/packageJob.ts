import {
  createPackageJob,
  fetchPackageArtifactMeta,
  fetchPackageCommands,
  fetchPackages,
  type PackageArtifactMeta,
  type PackageCommand,
} from "../api/client";

export type PackageCommandOption = {
  package_key: string;
  platform: string;
  catalog_scope: string;
  artifact_path_suffix_template: string;
  command_ref: string;
  entry_relative_path: string;
  sha256: string;
  size_bytes: number | null;
  disruptive: boolean;
};

export function entryKindFromPath(rel: string): string {
  const dot = rel.lastIndexOf(".");
  const ext = dot >= 0 ? rel.slice(dot).toLowerCase() : "";
  if (ext === ".bat" || ext === ".cmd") return "bat_cmd";
  if (ext === ".sh" || ext === ".bash") return "shell";
  if (ext === ".ps1") return "powershell";
  return "exe";
}

function buildArtifactUrl(
  host: string,
  choice: PackageCommandOption,
  hostPlatform: string,
): string {
  const base = window.location.origin;
  if (choice.artifact_path_suffix_template) {
    return base + choice.artifact_path_suffix_template.replace("{agent_id}", encodeURIComponent(host));
  }
  if (choice.catalog_scope === "platform") {
    const plat = choice.platform || hostPlatform;
    return (
      `${base}/api/v1/agents/${encodeURIComponent(host)}/command-bundles/` +
      `${encodeURIComponent(plat)}/${encodeURIComponent(choice.package_key)}.zip`
    );
  }
  return `${base}/api/v1/agents/${encodeURIComponent(host)}/command-bundles/${encodeURIComponent(choice.package_key)}.zip`;
}

export async function loadPackageCommandOptions(
  agentId: string,
  hostPlatform: string,
): Promise<{ catalogPlatform: string | null; options: PackageCommandOption[] }> {
  const pdata = await fetchPackages(agentId);
  const catalogPlatform = pdata.platform || hostPlatform || null;
  const packages = Array.isArray(pdata.packages) ? pdata.packages : [];
  const zipPackages = packages.filter((p) => p && p.kind === "zip" && p.package_key);

  const rows: PackageCommandOption[] = [];
  for (const p of zipPackages) {
    const key = String(p.package_key);
    const pkgPlatform = String(p.platform || catalogPlatform || "");
    const [cdata, mdata] = await Promise.all([
      fetchPackageCommands(key, catalogPlatform, agentId),
      fetchPackageArtifactMeta(key, catalogPlatform, agentId),
    ]);
    const cmds = Array.isArray(cdata.commands) ? cdata.commands : [];
    for (const cmd of cmds as PackageCommand[]) {
      if (!cmd?.command_ref || !cmd.entry_relative_path) continue;
      rows.push({
        package_key: key,
        platform: pkgPlatform,
        catalog_scope: String(mdata.catalog_scope || p.catalog_scope || "cross_platform"),
        artifact_path_suffix_template: mdata.artifact_path_suffix_template
          ? String(mdata.artifact_path_suffix_template)
          : "",
        command_ref: String(cmd.command_ref),
        entry_relative_path: String(cmd.entry_relative_path),
        sha256: String(mdata.sha256 || ""),
        size_bytes: mdata.size_bytes != null ? Number(mdata.size_bytes) : null,
        disruptive: Boolean(cmd.disruptive),
      });
    }
  }

  return { catalogPlatform, options: rows };
}

export async function queuePackageCommandJob(opts: {
  host: string;
  hostPlatform: string;
  choice: PackageCommandOption;
  requireUserApproval: boolean;
}): Promise<string> {
  const { host, hostPlatform, choice, requireUserApproval } = opts;
  const artifactUrl = buildArtifactUrl(host, choice, hostPlatform);
  const body = {
    type: "package_command",
    targets: { agent_ids: [host] },
    command_ref: choice.command_ref,
    package_version: "catalog",
    package: {
      package_key: choice.package_key,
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
    policy: { require_user_approval: requireUserApproval },
    timeout_seconds: 300,
    disruptive: Boolean(choice.disruptive),
  };
  const result = await createPackageJob(body);
  return String(result.job_id || "");
}

export type { PackageArtifactMeta };
