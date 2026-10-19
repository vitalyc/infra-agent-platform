import { packageKeyForCatalogZip } from "./packageCatalogTree";
import { entryKindFromPath, type PackageCommandOption } from "./packageJob";
import {
  AI_MODES,
  BF_MODES,
  catalogDownloadKey,
  parseArgvExtra,
  type CatalogKind,
  type FlowStep,
} from "./injectoCommandCatalog";

function assertVersionDownloaded(version: string, downloaded: Set<string>, title: string) {
  const v = String(version || "").trim();
  if (!v) throw new Error(`Select a version for “${title}”.`);
  if (!downloaded.has(v)) {
    throw new Error(
      `“${title}” uses version “${v}”, but it is not downloaded above. Add a Download (version) step first.`,
    );
  }
}

function assertPackageDownloaded(packageRef: string, downloaded: Set<string>, title: string) {
  const ref = String(packageRef || "").trim();
  if (!ref) throw new Error(`Select a package for “${title}”.`);
  if (!downloaded.has(ref)) {
    throw new Error(
      `“${title}” uses package “${ref}”, but it is not downloaded above. Add a Download (package) step first.`,
    );
  }
}

function assertCatalogDownloaded(root: string, prefix: string, downloaded: Set<string>, title: string) {
  const key = catalogDownloadKey(root, prefix);
  if (!String(root || "").trim() || !String(prefix || "").trim()) {
    throw new Error(`Select a catalog file or folder for “${title}”.`);
  }
  if (!downloaded.has(key)) {
    throw new Error(
      `“${title}” uses catalog “${root}/${prefix}”, but it is not downloaded above. Add a Download (catalog) step first.`,
    );
  }
}

function assertCustomDownloaded(uploadId: string, downloaded: Set<string>, title: string) {
  const id = String(uploadId || "").trim();
  if (!id) throw new Error(`Select a Custom User File for “${title}”.`);
  if (!downloaded.has(id)) {
    throw new Error(
      `“${title}” uses upload “${id}”, but it is not downloaded above. Add a Download (Custom User File) step first.`,
    );
  }
}

/** Legacy C# Installator Install() args — only for InjectoSetup. */
export const INSTALLATOR_SILENT_ARGS = ["/SILENT", "/NORESTART"];

export function bfRegistryValues(fifo: number): Record<string, number> {
  if (fifo === 1) {
    return {
      UseBFFifo: 1,
      BFOutputBuffers: 10,
      MLInputBuffers2: 6,
      renderer_mode: 0,
      "input.buffers": 6,
      "output.buffers": 10,
    };
  }
  return {
    UseBFFifo: 0,
    BFOutputBuffers: 1,
    MLInputBuffers2: 1,
    renderer_mode: 1,
    "input.buffers": 1,
    "output.buffers": 1,
  };
}

export type S3TreeSource = "installator_version" | "model";

export function buildS3TreePackageStep(opts: {
  stepId: string;
  agentId: string;
  source: S3TreeSource;
  name: string;
  entryRelativePath: string;
  run: boolean;
  argvExtra?: string[];
}): Record<string, unknown> {
  const base = window.location.origin;
  const encoded = encodeURIComponent(opts.name);
  const pathRoot =
    opts.source === "model"
      ? `/api/v1/agents/{agent_id}/installator/models/${encoded}`
      : `/api/v1/agents/{agent_id}/installator/versions/${encoded}`;
  const url = base + pathRoot.replace("{agent_id}", encodeURIComponent(opts.agentId)) + "/manifest";
  const rel = opts.entryRelativePath || ".";
  const stem = rel === "." ? "download" : rel.replace(/\.[^.]+$/, "");
  const packageKey = opts.source === "model" ? `model:${opts.name}` : opts.name;

  return {
    id: opts.stepId,
    op: "package_command",
    enabled: true,
    command_ref: `${opts.source === "model" ? "model/" : ""}${opts.name}/${stem}`,
    package: {
      package_key: packageKey,
      package_version: null,
      artifact: {
        kind: "s3_tree",
        source: opts.source,
        name: opts.name,
        url,
        sha256: null,
        size_bytes: null,
      },
    },
    entry: {
      relative_path: rel,
      kind: opts.run ? entryKindFromPath(rel) : "download_only",
      run: opts.run,
      argv_extra: Array.isArray(opts.argvExtra) ? opts.argvExtra : [],
    },
  };
}

export function buildCatalogTreeStep(opts: {
  stepId: string;
  agentId: string;
  root: string;
  prefix: string;
  entryRelativePath: string;
  run: boolean;
  argvExtra?: string[];
}): Record<string, unknown> {
  const base = window.location.origin;
  const root = String(opts.root || "").trim();
  const prefix = String(opts.prefix || "").trim();
  const url =
    base +
    `/api/v1/agents/{agent_id}/catalog/manifest?root=${encodeURIComponent(root)}&prefix=${encodeURIComponent(prefix)}`;
  const rel = opts.entryRelativePath || ".";
  const name = `${root}/${prefix}`;
  const argv = Array.isArray(opts.argvExtra) ? opts.argvExtra : [];

  return {
    id: opts.stepId,
    op: "package_command",
    enabled: true,
    command_ref: opts.run ? `catalog/${name}/run` : `catalog/${name}/download`,
    package: {
      package_key: `catalog:${name}`,
      package_version: null,
      artifact: {
        kind: "s3_tree",
        source: "catalog",
        name,
        url,
        sha256: null,
        size_bytes: null,
      },
    },
    entry: {
      relative_path: rel,
      kind: opts.run ? entryKindFromPath(rel) : "download_only",
      run: opts.run,
      argv_extra: argv,
    },
  };
}

export function buildCatalogPackageStep(opts: {
  stepId: string;
  agentId: string;
  choice: PackageCommandOption;
  run: boolean;
  entryRelativePath?: string;
  argvExtra?: string[];
}): Record<string, unknown> {
  const base = window.location.origin;
  const suffix =
    opts.choice.artifact_path_suffix_template ||
    `/api/v1/agents/{agent_id}/command-bundles/${encodeURIComponent(opts.choice.package_key)}.zip`;
  const url = base + suffix.replace("{agent_id}", encodeURIComponent(opts.agentId));
  const argv = Array.isArray(opts.argvExtra) ? opts.argvExtra : [];
  const rel = String(opts.entryRelativePath || opts.choice.entry_relative_path || ".").trim() || ".";

  return {
    id: opts.stepId,
    op: "package_command",
    enabled: true,
    command_ref: opts.run
      ? opts.choice.command_ref
      : `${opts.choice.package_key}/download`,
    package: {
      package_key: opts.choice.package_key,
      package_version: opts.choice.package_version,
      artifact: {
        kind: "zip",
        url,
        sha256: opts.choice.sha256,
        size_bytes: opts.choice.size_bytes,
      },
    },
    entry: {
      relative_path: rel,
      kind: opts.run ? entryKindFromPath(rel) : "download_only",
      run: opts.run,
      argv_extra: argv,
    },
  };
}

export function buildCustomUploadPackageStep(opts: {
  stepId: string;
  agentId: string;
  uploadId: string;
  sha256: string;
  sizeBytes?: number | null;
  entryRelativePath: string;
  run: boolean;
  argvExtra?: string[];
  filename?: string;
}): Record<string, unknown> {
  const base = window.location.origin;
  const url =
    base +
    `/api/v1/agents/${encodeURIComponent(opts.agentId)}/script-uploads/${encodeURIComponent(opts.uploadId)}.zip`;
  const rel = String(opts.entryRelativePath || ".").trim() || ".";
  const label = opts.filename || opts.uploadId;
  const argv = Array.isArray(opts.argvExtra) ? opts.argvExtra : [];

  return {
    id: opts.stepId,
    op: "package_command",
    enabled: true,
    command_ref: opts.run ? `script-upload/${opts.uploadId}/run` : `script-upload/${opts.uploadId}/download`,
    package: {
      package_key: `script-upload:${opts.uploadId}`,
      package_version: null,
      artifact: {
        kind: "zip",
        url,
        sha256: opts.sha256,
        size_bytes: opts.sizeBytes != null ? Number(opts.sizeBytes) : null,
        name: label,
        source: "script_upload",
      },
    },
    entry: {
      relative_path: rel,
      kind: opts.run ? entryKindFromPath(rel) : "download_only",
      run: opts.run,
      argv_extra: argv,
    },
  };
}

function findOption(pkgOptions: PackageCommandOption[], refOrKey: string): PackageCommandOption | null {
  const q = String(refOrKey || "").trim();
  if (!q) return null;
  return pkgOptions.find((o) => o.command_ref === q || o.package_key === q) || null;
}

/** Prefer any command option for package_key (download-only does not need a specific entry). */
function findPackageOption(pkgOptions: PackageCommandOption[], refOrKey: string): PackageCommandOption | null {
  const direct = findOption(pkgOptions, refOrKey);
  if (direct) return direct;
  const q = String(refOrKey || "").trim();
  if (!q) return null;
  return pkgOptions.find((o) => o.package_key === q) || null;
}

export type CompileFlowContext = {
  agentId: string;
  pkgOptions: PackageCommandOption[];
};

/**
 * Compile Script Maker flow → injecto_recipe.steps[]
 */
export async function compileFlow(
  steps: FlowStep[],
  ctx: CompileFlowContext,
): Promise<Record<string, unknown>[]> {
  const agentId = String(ctx.agentId || "").trim();
  if (!agentId) throw new Error("Select a target Injecto host.");

  const outSteps: Record<string, unknown>[] = [];
  const downloadedVersions = new Set<string>();
  const downloadedPackages = new Set<string>();
  /** catalogDownloadKey -> package ref when the pick is a commands zip */
  const downloadedCatalogs = new Map<string, { packageRef: string; kind: CatalogKind }>();
  /** uploadId -> meta from Download(custom) */
  const downloadedCustoms = new Map<
    string,
    { sha256: string; sizeBytes?: number; entry: string; filename?: string }
  >();

  for (const row of steps) {
    if (!row.enabled) continue;
    const title = row.title || row.kind;
    const p = row.params || {};

    if (row.kind === "download") {
      const src = p.downloadSource || "version";
      if (src === "catalog") {
        const root = String(p.catalogRoot || "").trim();
        const prefix = String(p.catalogPrefix || "").trim();
        const kind: CatalogKind = p.catalogKind === "prefix" ? "prefix" : "object";
        if (!root || !prefix) throw new Error(`Select a catalog file or folder for “${title}”.`);
        let packageRef = String(p.packageRef || "").trim();
        if (!packageRef && root === "commands" && kind === "object") {
          packageRef = packageKeyForCatalogZip(ctx.pkgOptions, prefix);
        }
        downloadedCatalogs.set(catalogDownloadKey(root, prefix), { packageRef, kind });
        if (packageRef) {
          const choice = findPackageOption(ctx.pkgOptions, packageRef);
          if (!choice) throw new Error(`Catalog package “${packageRef}” is not in the commands catalog.`);
          downloadedPackages.add(choice.package_key);
          downloadedPackages.add(choice.command_ref);
          outSteps.push(
            buildCatalogPackageStep({
              stepId: row.id,
              agentId,
              choice,
              run: false,
              entryRelativePath: ".",
            }),
          );
        } else {
          outSteps.push(
            buildCatalogTreeStep({
              stepId: row.id,
              agentId,
              root,
              prefix,
              entryRelativePath: ".",
              run: false,
            }),
          );
        }
      } else if (src === "version") {
        const version = String(p.version || "").trim();
        if (!version) throw new Error(`Select a version for “${title}”.`);
        downloadedVersions.add(version);
        outSteps.push(
          buildS3TreePackageStep({
            stepId: row.id,
            agentId,
            source: "installator_version",
            name: version,
            entryRelativePath: ".",
            run: false,
          }),
        );
      } else if (src === "package") {
        const ref = String(p.packageRef || "").trim();
        const choice = findPackageOption(ctx.pkgOptions, ref);
        if (!choice) throw new Error(`Select a catalog package for “${title}”.`);
        downloadedPackages.add(choice.package_key);
        downloadedPackages.add(choice.command_ref);
        if (ref) downloadedPackages.add(ref);
        outSteps.push(
          buildCatalogPackageStep({
            stepId: row.id,
            agentId,
            choice,
            run: false,
            entryRelativePath: ".",
          }),
        );
      } else if (src === "model") {
        const model = String(p.model || "").trim();
        if (!model) throw new Error(`Select a model for “${title}”.`);
        outSteps.push(
          buildS3TreePackageStep({
            stepId: row.id,
            agentId,
            source: "model",
            name: model,
            entryRelativePath: ".",
            run: false,
          }),
        );
      } else if (src === "custom") {
        const uploadId = String(p.uploadId || "").trim();
        const sha256 = String(p.uploadSha256 || "").trim().toLowerCase();
        const entry = String(p.entry || p.file || "").trim();
        if (!uploadId) throw new Error(`Select a Custom User File for “${title}”.`);
        if (!sha256) throw new Error(`Custom User File “${uploadId}” is missing sha256 — re-select or re-upload.`);
        if (!entry) throw new Error(`Select an entry file for Custom User File “${title}”.`);
        downloadedCustoms.set(uploadId, {
          sha256,
          sizeBytes: p.uploadSizeBytes != null ? Number(p.uploadSizeBytes) : undefined,
          entry,
          filename: p.uploadFilename ? String(p.uploadFilename) : undefined,
        });
        outSteps.push(
          buildCustomUploadPackageStep({
            stepId: row.id,
            agentId,
            uploadId,
            sha256,
            sizeBytes: p.uploadSizeBytes,
            entryRelativePath: entry,
            run: false,
            filename: p.uploadFilename,
          }),
        );
      } else {
        throw new Error(`Unknown download source for “${title}”.`);
      }
    } else if (row.kind === "installator_install") {
      const version = String(p.version || "").trim();
      assertVersionDownloaded(version, downloadedVersions, title);
      outSteps.push(
        buildS3TreePackageStep({
          stepId: row.id,
          agentId,
          source: "installator_version",
          name: version,
          entryRelativePath: "InjectoSetup.exe",
          run: true,
          argvExtra: [...INSTALLATOR_SILENT_ARGS],
        }),
      );
    } else if (row.kind === "package_rename" || row.kind === "package_ml") {
      const choice = findOption(ctx.pkgOptions, String(p.packageRef || ""));
      if (!choice) throw new Error(`Select a package command for “${title}”.`);
      outSteps.push(
        buildCatalogPackageStep({
          stepId: row.id,
          agentId,
          choice,
          run: true,
        }),
      );
    } else if (row.kind === "registry_ai") {
      const mode = AI_MODES.find((m) => m.label === p.option) || AI_MODES[0];
      outSteps.push({
        id: row.id,
        op: "registry_set",
        hive: "hkcu_injecto",
        values: { EnableAIKeying: mode.value },
      });
    } else if (row.kind === "registry_preset") {
      const selected = p.option || "Basketball NBA (3D)";
      const presetType = selected.includes("(2D)") ? "2D" : "3D";
      const preset = selected.replace(/\s*\((2D|3D)\)\s*$/, "").trim();
      outSteps.push({
        id: row.id,
        op: "registry_set",
        hive: "hkcu_injecto",
        values: { Preset: preset, PresetType: presetType },
      });
    } else if (row.kind === "registry_bf") {
      const mode = BF_MODES.find((m) => m.label === p.option) || BF_MODES[0];
      outSteps.push({
        id: row.id,
        op: "registry_set",
        hive: "hkcu_injecto_bf",
        values: bfRegistryValues(mode.fifo),
      });
    } else if (row.kind === "run") {
      const source =
        p.source === "package" || p.source === "custom" || p.source === "catalog" ? p.source : "version";
      const argvExtra = parseArgvExtra(p.argv);
      if (source === "version") {
        const version = String(p.version || "").trim();
        const file = String(p.file || "").trim();
        assertVersionDownloaded(version, downloadedVersions, title);
        if (!file) throw new Error(`Select a bat/cmd/exe for “${title}”.`);
        outSteps.push(
          buildS3TreePackageStep({
            stepId: row.id,
            agentId,
            source: "installator_version",
            name: version,
            entryRelativePath: file,
            run: true,
            argvExtra,
          }),
        );
      } else if (source === "catalog") {
        const root = String(p.catalogRoot || "").trim();
        const prefix = String(p.catalogPrefix || "").trim();
        assertCatalogDownloaded(root, prefix, new Set(downloadedCatalogs.keys()), title);
        const hit = downloadedCatalogs.get(catalogDownloadKey(root, prefix))!;
        const entry = String(p.file || p.entry || "").trim();
        if (!entry || entry === ".") throw new Error(`Select a file to run for “${title}”.`);
        if (hit.packageRef) {
          const choice = findPackageOption(ctx.pkgOptions, hit.packageRef);
          if (!choice) throw new Error(`Catalog package “${hit.packageRef}” is not in the commands catalog.`);
          outSteps.push(
            buildCatalogPackageStep({
              stepId: row.id,
              agentId,
              choice,
              run: true,
              entryRelativePath: entry,
              argvExtra,
            }),
          );
        } else {
          outSteps.push(
            buildCatalogTreeStep({
              stepId: row.id,
              agentId,
              root,
              prefix,
              entryRelativePath: entry,
              run: true,
              argvExtra,
            }),
          );
        }
      } else if (source === "package") {
        const ref = String(p.packageRef || "").trim();
        assertPackageDownloaded(ref, downloadedPackages, title);
        const choice = findPackageOption(ctx.pkgOptions, ref);
        if (!choice) throw new Error(`Select a catalog package for “${title}”.`);
        const entry = String(p.file || p.entry || choice.entry_relative_path || "").trim();
        if (!entry || entry === ".") throw new Error(`Select a file to run for “${title}”.`);
        outSteps.push(
          buildCatalogPackageStep({
            stepId: row.id,
            agentId,
            choice,
            run: true,
            entryRelativePath: entry,
            argvExtra,
          }),
        );
      } else {
        const uploadId = String(p.uploadId || "").trim();
        assertCustomDownloaded(uploadId, new Set(downloadedCustoms.keys()), title);
        const meta = downloadedCustoms.get(uploadId)!;
        const entry = String(p.file || p.entry || meta.entry || "").trim();
        if (!entry) throw new Error(`Select a file to run for “${title}”.`);
        outSteps.push(
          buildCustomUploadPackageStep({
            stepId: row.id,
            agentId,
            uploadId,
            sha256: meta.sha256,
            sizeBytes: meta.sizeBytes,
            entryRelativePath: entry,
            run: true,
            argvExtra,
            filename: meta.filename,
          }),
        );
      }
    } else {
      throw new Error(`Unknown step kind: ${row.kind}`);
    }
  }

  if (!outSteps.length) throw new Error("Enable at least one step.");
  return outSteps;
}
