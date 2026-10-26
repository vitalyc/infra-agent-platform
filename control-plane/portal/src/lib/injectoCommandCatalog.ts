/** Command palette + flow step types for Script + Package Maker (Injecto pack optional). */

export const PRESETS = [
  "Basketball NBA (3D)",
  "Basketball WNBA (3D)",
  "Soccer MLS (3D)",
  "Football NFL (3D)",
  "Tennis ATP (3D)",
  "Hockey (2D)",
  "Basketball (2D)",
] as const;

export const AI_MODES = [
  { label: "None", value: 0 },
  { label: "Single Machine", value: 1 },
  { label: "2Box Segmento", value: 2 },
  { label: "2Box Injecto", value: 3 },
] as const;

export const BF_MODES = [
  { label: "FrameStore", fifo: 0 },
  { label: "FIFO", fifo: 1 },
] as const;

/** Suggested ML plugin package keys (operator may still pick any catalog option). */
export const ML_PLUGIN_HINTS = ["1.7.0.51", "2.7.3.5"] as const;

export type CommandKind =
  | "download"
  | "installator_install"
  | "run"
  | "package_rename"
  | "package_ml"
  | "registry_ai"
  | "registry_preset"
  | "registry_bf";

/** Download step materialize source. */
export type DownloadSource = "catalog" | "version" | "package" | "model" | "custom";

/** Catalog pick: one S3 object, or a folder prefix (trailing slash). */
export type CatalogKind = "object" | "prefix";

/**
 * Run step source — subset of downloads that can be executed.
 * (Model downloads are materialize-only; not runnable here.)
 */
export type RunSource = "version" | "package" | "custom" | "catalog";

export type FlowStepParams = {
  /** Download: catalog | version | package | model | custom */
  downloadSource?: DownloadSource;
  /** Catalog location id (infra-agent, commands, installator, models). */
  catalogRoot?: string;
  /** Object key or folder prefix relative to that location. */
  catalogPrefix?: string;
  catalogKind?: CatalogKind;
  /** Operator-facing path, kept so the step still reads after reload. */
  catalogLabel?: string;
  /** Installator version folder name. */
  version?: string;
  /** Model folder name under s3 models prefix. */
  model?: string;
  /** Runnable file inside installator version tree or zip. */
  file?: string;
  /** Catalog package command_ref or package_key. */
  packageRef?: string;
  /** Registry / enum option label. */
  option?: string;
  /** Run: version | package | custom | catalog (must match a prior Download). */
  source?: RunSource;
  /** Extra argv for run steps (space-separated in UI). */
  argv?: string;
  /** Script Maker tmp upload id (Custom User File). */
  uploadId?: string;
  /** Entry path inside uploaded/catalog zip when needed at download time. */
  entry?: string;
  /** Cached upload/package display name for UI. */
  uploadFilename?: string;
  /** Cached sha256 for custom upload (compile). */
  uploadSha256?: string;
  /** Cached size for custom upload (compile). */
  uploadSizeBytes?: number;
};

export type FlowStep = {
  id: string;
  kind: CommandKind;
  title: string;
  enabled: boolean;
  params: FlowStepParams;
};

export type CommandDef = {
  kind: CommandKind;
  label: string;
  description: string;
  defaultParams: FlowStepParams;
  /** When true, only shown for Injecto/Windows hosts. */
  injectoOnly?: boolean;
};

/** Global Script + Package Maker steps (any OS). */
export const CORE_COMMAND_PALETTE: CommandDef[] = [
  {
    kind: "download",
    label: "Download",
    description: "Copy a catalog file or folder, or a Custom User File, onto the host — no run yet",
    defaultParams: { downloadSource: "catalog", catalogRoot: "", catalogPrefix: "", catalogKind: "object" },
  },
  {
    kind: "run",
    label: "Run",
    description: "Run an entry from a prior Download in this script (.sh / .ps1 / .bat / .exe)",
    defaultParams: { source: "package", version: "", file: "", packageRef: "", uploadId: "", argv: "" },
  },
];

/** Injecto Windows pack — Installator, registry, helpers. Hidden on Linux / non-Injecto. */
export const INJECTO_COMMAND_PALETTE: CommandDef[] = [
  {
    kind: "download",
    label: "Download (Injecto)",
    description: "Materialize Installator version, model, catalog package, or Custom User File",
    defaultParams: { downloadSource: "version", version: "" },
    injectoOnly: true,
  },
  {
    kind: "installator_install",
    label: "Install InjectoSetup",
    description: "Run InjectoSetup.exe from a version already added via Download",
    defaultParams: { version: "" },
    injectoOnly: true,
  },
  {
    kind: "package_rename",
    label: "Rename current version",
    description: "Catalog helper package (injecto-helpers)",
    defaultParams: { packageRef: "" },
    injectoOnly: true,
  },
  {
    kind: "package_ml",
    label: "Install ML Plugin",
    description: "Catalog package for MediaLook plugin",
    defaultParams: { packageRef: "" },
    injectoOnly: true,
  },
  {
    kind: "registry_ai",
    label: "Set AI Mode",
    description: "HKCU EnableAIKeying",
    defaultParams: { option: "None" },
    injectoOnly: true,
  },
  {
    kind: "registry_preset",
    label: "Set Preset",
    description: "HKCU Preset / PresetType",
    defaultParams: { option: PRESETS[0] },
    injectoOnly: true,
  },
  {
    kind: "registry_bf",
    label: "Set BF Mode",
    description: "Bluefish FIFO / FrameStore registry values",
    defaultParams: { option: "FrameStore" },
    injectoOnly: true,
  },
];

/** Full palette (core + Injecto). Prefer paletteForContext() in the UI. */
export const COMMAND_PALETTE: CommandDef[] = [
  ...CORE_COMMAND_PALETTE,
  ...INJECTO_COMMAND_PALETTE.filter((c) => c.kind !== "download"),
];

export function paletteForContext(opts: { showInjectoPack: boolean }): {
  core: CommandDef[];
  injecto: CommandDef[];
} {
  return {
    core: CORE_COMMAND_PALETTE,
    injecto: opts.showInjectoPack ? INJECTO_COMMAND_PALETTE.filter((c) => c.kind !== "download") : [],
  };
}

/** Download source options available for the selected host context. */
export function downloadSourcesForContext(opts: { showInjectoPack: boolean }): DownloadSource[] {
  if (opts.showInjectoPack) return ["catalog", "version", "package", "model", "custom"];
  return ["catalog", "package", "custom"];
}

function isEnabledDownload(step: FlowStep | undefined): step is FlowStep {
  return Boolean(step && step.enabled && step.kind === "download");
}

/** Versions declared by enabled Download(version) steps before `beforeIndex` (exclusive). */
export function downloadedVersionsBefore(steps: FlowStep[], beforeIndex: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const end = Math.max(0, Math.min(beforeIndex, steps.length));
  for (let i = 0; i < end; i++) {
    const s = steps[i];
    if (!isEnabledDownload(s)) continue;
    if ((s.params?.downloadSource || "version") !== "version") continue;
    const v = String(s.params?.version || "").trim();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

export type DownloadedPackageRef = {
  packageRef: string;
  label: string;
};

/** Catalog packages declared by enabled Download(package) steps before index. */
export function downloadedPackagesBefore(steps: FlowStep[], beforeIndex: number): DownloadedPackageRef[] {
  const seen = new Set<string>();
  const out: DownloadedPackageRef[] = [];
  const end = Math.max(0, Math.min(beforeIndex, steps.length));
  for (let i = 0; i < end; i++) {
    const s = steps[i];
    if (!isEnabledDownload(s)) continue;
    if (s.params?.downloadSource !== "package") continue;
    const ref = String(s.params?.packageRef || "").trim();
    if (!ref || seen.has(ref)) continue;
    seen.add(ref);
    out.push({ packageRef: ref, label: ref });
  }
  return out;
}

export type DownloadedCatalogRef = {
  catalogRoot: string;
  catalogPrefix: string;
  catalogKind: CatalogKind;
  label: string;
  /** Set when the pick is a commands zip that exists in the install-package catalog. */
  packageRef?: string;
};

export function catalogDownloadKey(root: string, prefix: string): string {
  return `${String(root || "").trim()}\0${String(prefix || "").trim()}`;
}

/** Catalog files/folders declared by enabled Download(catalog) steps before index. */
export function downloadedCatalogsBefore(steps: FlowStep[], beforeIndex: number): DownloadedCatalogRef[] {
  const seen = new Set<string>();
  const out: DownloadedCatalogRef[] = [];
  const end = Math.max(0, Math.min(beforeIndex, steps.length));
  for (let i = 0; i < end; i++) {
    const s = steps[i];
    if (!isEnabledDownload(s)) continue;
    if (s.params?.downloadSource !== "catalog") continue;
    const catalogRoot = String(s.params?.catalogRoot || "").trim();
    const catalogPrefix = String(s.params?.catalogPrefix || "").trim();
    if (!catalogRoot || !catalogPrefix) continue;
    const key = catalogDownloadKey(catalogRoot, catalogPrefix);
    if (seen.has(key)) continue;
    seen.add(key);
    const kind: CatalogKind = s.params?.catalogKind === "prefix" ? "prefix" : "object";
    out.push({
      catalogRoot,
      catalogPrefix,
      catalogKind: kind,
      label: String(s.params?.catalogLabel || `${catalogRoot}/${catalogPrefix}`).trim(),
      packageRef: String(s.params?.packageRef || "").trim() || undefined,
    });
  }
  return out;
}

export type DownloadedCustomRef = {
  uploadId: string;
  filename: string;
  entry: string;
  sha256?: string;
  sizeBytes?: number;
};

/** Custom uploads declared by enabled Download(custom) steps before index. */
export function downloadedCustomsBefore(steps: FlowStep[], beforeIndex: number): DownloadedCustomRef[] {
  const seen = new Set<string>();
  const out: DownloadedCustomRef[] = [];
  const end = Math.max(0, Math.min(beforeIndex, steps.length));
  for (let i = 0; i < end; i++) {
    const s = steps[i];
    if (!isEnabledDownload(s)) continue;
    if (s.params?.downloadSource !== "custom") continue;
    const uploadId = String(s.params?.uploadId || "").trim();
    if (!uploadId || seen.has(uploadId)) continue;
    seen.add(uploadId);
    out.push({
      uploadId,
      filename: String(s.params?.uploadFilename || uploadId).trim() || uploadId,
      entry: String(s.params?.entry || s.params?.file || "").trim(),
      sha256: s.params?.uploadSha256 ? String(s.params.uploadSha256) : undefined,
      sizeBytes: s.params?.uploadSizeBytes != null ? Number(s.params.uploadSizeBytes) : undefined,
    });
  }
  return out;
}

export type AvailableRunSource = {
  source: RunSource;
  label: string;
};

/** Run sources that have at least one Download above this step. */
export function availableRunSourcesBefore(steps: FlowStep[], beforeIndex: number): AvailableRunSource[] {
  const out: AvailableRunSource[] = [];
  if (downloadedVersionsBefore(steps, beforeIndex).length) {
    out.push({ source: "version", label: "Installator version" });
  }
  if (downloadedPackagesBefore(steps, beforeIndex).length) {
    out.push({ source: "package", label: "Catalog package" });
  }
  if (downloadedCustomsBefore(steps, beforeIndex).length) {
    out.push({ source: "custom", label: "Custom User File" });
  }
  if (downloadedCatalogsBefore(steps, beforeIndex).length) {
    out.push({ source: "catalog", label: "Catalog" });
  }
  return out;
}

/** True when this step consumes an installator version that must be downloaded above. */
export function stepUsesDownloadedVersion(step: FlowStep): boolean {
  if (step.kind === "installator_install") return true;
  if (step.kind === "run" && (step.params?.source || "version") === "version") return true;
  return false;
}

let _seq = 0;

export function createFlowStep(kind: CommandKind): FlowStep {
  const def =
    CORE_COMMAND_PALETTE.find((c) => c.kind === kind) ||
    INJECTO_COMMAND_PALETTE.find((c) => c.kind === kind) ||
    COMMAND_PALETTE.find((c) => c.kind === kind);
  if (!def) throw new Error(`unknown_command_kind:${kind}`);
  _seq += 1;
  return {
    id: `${kind}-${Date.now().toString(36)}-${_seq}`,
    kind,
    title: def.label,
    enabled: true,
    params: { ...def.defaultParams },
  };
}

/** Run combo: exe/bat/cmd/ps1/sh; Install owns InjectoSetup*; skip txt. */
export function isRunnableCandidate(fileName: string): boolean {
  const name = String(fileName || "");
  const lower = name.toLowerCase();
  if (!name || lower.includes("injectosetup") || lower.includes(".txt")) return false;
  return (
    lower.endsWith(".exe") ||
    lower.endsWith(".bat") ||
    lower.endsWith(".cmd") ||
    lower.endsWith(".ps1") ||
    lower.endsWith(".sh") ||
    lower.endsWith(".bash")
  );
}

export function parseArgvExtra(raw: string | undefined): string[] {
  const s = String(raw || "").trim();
  if (!s) return [];
  return s.split(/\s+/).filter(Boolean);
}

/** Collect distinct tmp upload ids still referenced by the flow. */
export function collectTmpUploadIds(steps: FlowStep[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of steps) {
    if (!s.enabled) continue;
    const id = String(s.params?.uploadId || "").trim();
    if (!id || seen.has(id)) continue;
    const isCustomDownload = s.kind === "download" && (s.params?.downloadSource || "") === "custom";
    const isCustomRun = s.kind === "run" && (s.params?.source || "") === "custom";
    if (!isCustomDownload && !isCustomRun) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** True when the flow uses Injecto-only step kinds (registry / setup / rename / ml). */
export function flowUsesInjectoOnlySteps(steps: FlowStep[]): boolean {
  const injectoKinds = new Set(
    INJECTO_COMMAND_PALETTE.filter((c) => c.kind !== "download").map((c) => c.kind),
  );
  return steps.some((s) => s.enabled && injectoKinds.has(s.kind));
}
