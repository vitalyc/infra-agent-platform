import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  createInjectoRecipeJob,
  fetchHosts,
  fetchInstallatorModels,
  fetchInstallatorVersionFiles,
  fetchInstallatorVersions,
  fetchScriptUploads,
  publishScriptUpload,
  uploadScriptFile,
  type HostListItem,
  type ScriptUploadMeta,
} from "../api/client";
import { CatalogFilePicker, type CatalogPick } from "../components/CatalogFilePicker";
import {
  AI_MODES,
  BF_MODES,
  PRESETS,
  availableRunSourcesBefore,
  catalogDownloadKey,
  collectTmpUploadIds,
  createFlowStep,
  downloadSourcesForContext,
  downloadedCatalogsBefore,
  downloadedCustomsBefore,
  downloadedPackagesBefore,
  downloadedVersionsBefore,
  flowUsesInjectoOnlySteps,
  isRunnableCandidate,
  paletteForContext,
  stepUsesDownloadedVersion,
  type CommandKind,
  type DownloadSource,
  type DownloadedCatalogRef,
  type FlowStep,
  type FlowStepParams,
  type RunSource,
} from "../lib/injectoCommandCatalog";
import { compileFlow } from "../lib/injectoRecipeCompile";
import { packageKeyForCatalogZip } from "../lib/packageCatalogTree";
import {
  buildScriptDocument,
  downloadScriptJson,
  loadScriptDraft,
  readScriptFile,
  rewriteUploadToPackage,
  saveScriptDraft,
} from "../lib/injectoScriptIo";
import {
  formatPackageCommandOptionLabel,
  isWindowsHostPlatform,
  loadPackageCommandOptions,
  type PackageCommandOption,
} from "../lib/packageJob";
import { usePageTitle } from "../lib/pageTitle";
import { isInjectoHost } from "../lib/hostInventory";
import { cn } from "../lib/statusUi";

const selectClass = "w-full bg-muted/30 border border-border/50 rounded px-2 py-1 text-xs font-mono";
const btnGhost =
  "px-2 py-1 text-[11px] font-mono rounded border border-border bg-muted/30 text-muted-foreground hover:text-foreground disabled:opacity-40";

function moveStep(steps: FlowStep[], id: string, dir: -1 | 1): FlowStep[] {
  const i = steps.findIndex((s) => s.id === id);
  if (i < 0) return steps;
  const j = i + dir;
  if (j < 0 || j >= steps.length) return steps;
  const next = steps.slice();
  const tmp = next[i];
  next[i] = next[j];
  next[j] = tmp;
  return next;
}

function VersionSelect(props: {
  value: string;
  versions: string[];
  loading?: boolean;
  emptyLabel?: string;
  onChange: (v: string) => void;
}) {
  const empty =
    props.emptyLabel ||
    (props.loading ? "Loading versions…" : props.versions.length ? "Select version…" : "No versions");
  return (
    <select
      className={selectClass}
      value={props.value}
      disabled={Boolean(props.loading) || !props.versions.length}
      onChange={(e) => props.onChange(e.target.value)}
    >
      <option value="">{empty}</option>
      {props.versions.map((v) => (
        <option key={v} value={v}>
          {v}
        </option>
      ))}
    </select>
  );
}

function FileSelect(props: {
  value: string;
  files: string[];
  loading: boolean;
  version: string;
  onChange: (v: string) => void;
}) {
  return (
    <select
      className={selectClass}
      value={props.value}
      disabled={!props.version || props.loading || !props.files.length}
      onChange={(e) => props.onChange(e.target.value)}
    >
      <option value="">
        {!props.version
          ? "Select version first…"
          : props.loading
            ? "Loading files…"
            : props.files.length
              ? "Select exe/bat/cmd…"
              : "No runnables"}
      </option>
      {props.files.map((f) => (
        <option key={f} value={f}>
          {f}
        </option>
      ))}
    </select>
  );
}

function PackageSelect(props: {
  value: string;
  options: PackageCommandOption[];
  loading: boolean;
  onChange: (v: string) => void;
  hintKeys?: readonly string[];
}) {
  const sorted = useMemo(() => {
    const opts = props.options.slice();
    if (!props.hintKeys?.length) return opts;
    const hints = new Set(props.hintKeys.map(String));
    opts.sort((a, b) => {
      const ah = hints.has(a.package_key) || hints.has(a.command_ref) ? 0 : 1;
      const bh = hints.has(b.package_key) || hints.has(b.command_ref) ? 0 : 1;
      return ah - bh;
    });
    return opts;
  }, [props.options, props.hintKeys]);

  return (
    <select
      className={selectClass}
      value={props.value}
      disabled={props.loading || !sorted.length}
      onChange={(e) => props.onChange(e.target.value)}
    >
      <option value="">{props.loading ? "Loading packages…" : "Select command…"}</option>
      {sorted.map((o) => (
        <option key={o.command_ref} value={o.command_ref}>
          {formatPackageCommandOptionLabel(o)}
        </option>
      ))}
    </select>
  );
}

function PackageKeySelect(props: {
  value: string;
  options: PackageCommandOption[];
  loading: boolean;
  allowedKeys?: string[];
  emptyLabel?: string;
  onChange: (packageKey: string) => void;
}) {
  const keys = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const o of props.options) {
      const k = o.package_key;
      if (!k || seen.has(k)) continue;
      if (props.allowedKeys && !props.allowedKeys.includes(k) && !props.allowedKeys.includes(o.command_ref)) {
        continue;
      }
      seen.add(k);
      out.push(k);
    }
    return out.sort();
  }, [props.options, props.allowedKeys]);

  return (
    <select
      className={selectClass}
      value={props.value}
      disabled={props.loading || !keys.length}
      onChange={(e) => props.onChange(e.target.value)}
    >
      <option value="">
        {props.emptyLabel || (props.loading ? "Loading packages…" : keys.length ? "Select package…" : "No packages")}
      </option>
      {keys.map((k) => (
        <option key={k} value={k}>
          {k}
        </option>
      ))}
    </select>
  );
}

function CatalogRunFields(props: {
  catalogs: DownloadedCatalogRef[];
  pkgOptions: PackageCommandOption[];
  catalogRoot: string;
  catalogPrefix: string;
  file: string;
  onPatch: (patch: Partial<FlowStepParams>) => void;
}) {
  const selected = props.catalogs.find(
    (c) => c.catalogRoot === props.catalogRoot && c.catalogPrefix === props.catalogPrefix,
  );
  const packageRef =
    selected?.packageRef ||
    (selected?.catalogRoot === "commands" && selected.catalogKind === "object"
      ? packageKeyForCatalogZip(props.pkgOptions, selected.catalogPrefix)
      : "");
  const packageEntries = props.pkgOptions
    .filter((o) => packageRef && (o.package_key === packageRef || o.command_ref === packageRef))
    .map((o) => o.entry_relative_path);
  const objectName =
    selected?.catalogKind === "object"
      ? selected.catalogPrefix.replace(/\/+$/, "").split("/").pop() || selected.catalogPrefix
      : "";

  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Downloaded</span>
        <select
          className={selectClass}
          value={selected ? catalogDownloadKey(selected.catalogRoot, selected.catalogPrefix) : ""}
          onChange={(e) => {
            const hit = props.catalogs.find(
              (c) => catalogDownloadKey(c.catalogRoot, c.catalogPrefix) === e.target.value,
            );
            if (!hit) {
              props.onPatch({
                catalogRoot: "",
                catalogPrefix: "",
                catalogKind: undefined,
                catalogLabel: "",
                packageRef: "",
                file: "",
                entry: "",
              });
              return;
            }
            const name =
              hit.catalogKind === "object"
                ? hit.catalogPrefix.replace(/\/+$/, "").split("/").pop() || hit.catalogPrefix
                : "";
            const resolvedPackage =
              hit.packageRef ||
              (hit.catalogRoot === "commands" && hit.catalogKind === "object"
                ? packageKeyForCatalogZip(props.pkgOptions, hit.catalogPrefix)
                : "");
            props.onPatch({
              source: "catalog",
              catalogRoot: hit.catalogRoot,
              catalogPrefix: hit.catalogPrefix,
              catalogKind: hit.catalogKind,
              catalogLabel: hit.label,
              packageRef: resolvedPackage,
              file: !resolvedPackage && hit.catalogKind === "object" && isRunnableCandidate(name) ? name : "",
              entry: !resolvedPackage && hit.catalogKind === "object" && isRunnableCandidate(name) ? name : "",
            });
          }}
        >
          <option value="">
            {props.catalogs.length ? "Select downloaded catalog item…" : "Add Download (catalog) above…"}
          </option>
          {props.catalogs.map((c) => (
            <option key={catalogDownloadKey(c.catalogRoot, c.catalogPrefix)} value={catalogDownloadKey(c.catalogRoot, c.catalogPrefix)}>
              {c.label}
            </option>
          ))}
        </select>
      </div>
      {packageRef ? (
        <div className="space-y-1">
          <span className="text-[10px] text-muted-foreground uppercase tracking-wide">File</span>
          <select
            className={selectClass}
            value={props.file}
            onChange={(e) => props.onPatch({ file: e.target.value, entry: e.target.value })}
          >
            <option value="">{packageEntries.length ? "Select entry…" : "No entries"}</option>
            {[...new Set(packageEntries)].map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {selected && !packageRef && selected.catalogKind === "object" ? (
        <div className="text-[10px] text-muted-foreground font-mono">
          {objectName && isRunnableCandidate(objectName)
            ? `File: ${objectName}`
            : `${objectName || "This file"} is copied onto the host. Run needs .exe, .bat, .cmd, .ps1, or .sh.`}
        </div>
      ) : null}
      {selected && !packageRef && selected.catalogKind === "prefix" ? (
        <div className="space-y-1">
          <span className="text-[10px] text-muted-foreground uppercase tracking-wide">
            File inside folder{props.file ? `: ${props.file}` : ""}
          </span>
          <CatalogFilePicker
            rootId={selected.catalogRoot}
            basePrefix={selected.catalogPrefix}
            runnableOnly
            onPickFile={(pick) => {
              const rel = pick.key.startsWith(selected.catalogPrefix)
                ? pick.key.slice(selected.catalogPrefix.length)
                : pick.key;
              props.onPatch({ file: rel, entry: rel, source: "catalog" });
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

function StepParamsEditor(props: {
  step: FlowStep;
  stepIndex: number;
  steps: FlowStep[];
  catalogVersions: string[];
  loadingCatalogVersions: boolean;
  catalogModels: string[];
  loadingCatalogModels: boolean;
  downloadedVersions: string[];
  pkgOptions: PackageCommandOption[];
  loadingPkgs: boolean;
  runnablesByVersion: Record<string, string[]>;
  loadingRunnables: Record<string, boolean>;
  ensureRunnables: (version: string) => void;
  scriptUploads: ScriptUploadMeta[];
  loadingUploads: boolean;
  onRefreshUploads: () => void;
  showInjectoPack: boolean;
  onPatch: (patch: Partial<FlowStepParams>) => void;
}) {
  const { step, onPatch, ensureRunnables, downloadedVersions, showInjectoPack } = props;
  const p = step.params;
  const version = String(p.version || "");
  const model = String(p.model || "");
  const files = props.runnablesByVersion[version] || [];
  const loadingFiles = Boolean(props.loadingRunnables[version]);
  const downloadedEmptyLabel = downloadedVersions.length
    ? "Select downloaded version…"
    : "Add Download (version) above…";
  const customFileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    const needsFiles =
      Boolean(version) && step.kind === "run" && (p.source || "version") === "version";
    if (needsFiles) ensureRunnables(version);
  }, [version, step.kind, p.source, ensureRunnables]);

  useEffect(() => {
    if (step.kind !== "run") return;
    const available = availableRunSourcesBefore(props.steps, props.stepIndex);
    const ids = new Set(available.map((a) => a.source));
    const cur = p.source;
    if (cur && ids.has(cur)) return;
    if (available.length === 1) {
      onPatch({ source: available[0].source });
    } else if (cur && !ids.has(cur)) {
      onPatch({
        source: undefined,
        version: "",
        file: "",
        packageRef: "",
        uploadId: "",
        entry: "",
        catalogRoot: "",
        catalogPrefix: "",
        catalogKind: undefined,
        catalogLabel: "",
      });
    }
  }, [step.kind, props.steps, props.stepIndex, p.source, onPatch]);

  function applyUploadMeta(meta: ScriptUploadMeta) {
    const entry =
      meta.entries?.length === 1
        ? meta.entries[0].entry_relative_path
        : String(p.entry || "");
    onPatch({
      downloadSource: "custom",
      uploadId: meta.upload_id,
      uploadFilename: meta.filename,
      uploadSha256: meta.sha256,
      uploadSizeBytes: meta.size_bytes,
      entry,
      file: entry,
      version: "",
      packageRef: "",
    });
  }

  function applyCatalogPick(pick: CatalogPick, kind: "object" | "prefix") {
    const packageRef =
      kind === "object" && pick.root === "commands" ? packageKeyForCatalogZip(props.pkgOptions, pick.key) : "";
    const baseName = pick.key.replace(/\/+$/, "").split("/").pop() || pick.key;
    onPatch({
      downloadSource: "catalog",
      catalogRoot: pick.root,
      catalogPrefix: pick.key,
      catalogKind: kind,
      catalogLabel: `${pick.rootLabel} / ${pick.key}`,
      packageRef,
      file: kind === "object" ? baseName : "",
      entry: kind === "object" ? baseName : "",
      version: "",
      model: "",
      uploadId: "",
      uploadFilename: "",
      uploadSha256: "",
      uploadSizeBytes: undefined,
    });
  }

  async function handleLocalUpload(file: File | null) {
    if (!file) return;
    setUploading(true);
    try {
      const meta = await uploadScriptFile(file);
      applyUploadMeta(meta);
      props.onRefreshUploads();
    } catch (e) {
      console.error(e);
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setUploading(false);
      if (customFileRef.current) customFileRef.current.value = "";
    }
  }

  if (step.kind === "download") {
    const allowedSources = downloadSourcesForContext({ showInjectoPack });
    const rawSrc: DownloadSource =
      p.downloadSource === "catalog" ||
      p.downloadSource === "package" ||
      p.downloadSource === "custom" ||
      p.downloadSource === "model" ||
      p.downloadSource === "version"
        ? p.downloadSource
        : showInjectoPack
          ? "version"
          : "package";
    const src: DownloadSource = allowedSources.includes(rawSrc) ? rawSrc : allowedSources[0] || "catalog";
    const selectedUpload = props.scriptUploads.find((u) => u.upload_id === p.uploadId);
    const entryOptions =
      selectedUpload?.entries?.map((e) => e.entry_relative_path) ||
      (p.entry ? [String(p.entry)] : []);

    return (
      <div className="space-y-2">
        <div className="space-y-1">
          <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Source</span>
          <select
            className={selectClass}
            value={src}
            onChange={(e) => {
              const next = e.target.value as DownloadSource;
              onPatch({
                downloadSource: next,
                version: "",
                model: "",
                packageRef: "",
                catalogRoot: "",
                catalogPrefix: "",
                catalogKind: undefined,
                catalogLabel: "",
                uploadId: "",
                uploadFilename: "",
                uploadSha256: "",
                uploadSizeBytes: undefined,
                entry: "",
                file: "",
              });
            }}
          >
            {allowedSources.includes("catalog") && <option value="catalog">Catalog</option>}
            {allowedSources.includes("version") && <option value="version">Installator version</option>}
            {allowedSources.includes("package") && <option value="package">Catalog package</option>}
            {allowedSources.includes("model") && <option value="model">Model</option>}
            {allowedSources.includes("custom") && <option value="custom">Custom User File</option>}
          </select>
        </div>

        {src === "catalog" ? (
          <div className="space-y-1">
            <div className="text-[11px] font-mono break-all">
              {p.catalogLabel
                ? `Selected: ${p.catalogLabel}${p.packageRef ? ` → package ${p.packageRef}` : ""}`
                : "Select a file or a folder."}
            </div>
            <CatalogFilePicker
              allowFolder
              onPickFile={(pick) => applyCatalogPick(pick, "object")}
              onPickFolder={(pick) => applyCatalogPick(pick, "prefix")}
            />
            <div className="text-[10px] text-muted-foreground leading-relaxed">
              Copies that file or folder onto the host. A commands zip that is an install package is extracted, so Run
              can start an entry. Other files land as themselves. The location root and Logs are not selectable.
            </div>
          </div>
        ) : null}

        {src === "version" ? (
          <div className="space-y-1">
            <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Version</span>
            <VersionSelect
              value={version}
              versions={props.catalogVersions}
              loading={props.loadingCatalogVersions}
              onChange={(v) => onPatch({ version: v, file: "" })}
            />
            <div className="text-[10px] text-muted-foreground">
              Syncs installator files when the recipe runs — later Run steps can use files from it.
            </div>
          </div>
        ) : null}

        {src === "package" ? (
          <div className="space-y-1">
            <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Package</span>
            <PackageKeySelect
              value={String(p.packageRef || "")}
              options={props.pkgOptions}
              loading={props.loadingPkgs}
              onChange={(k) => onPatch({ packageRef: k, file: "", entry: "" })}
            />
            <div className="text-[10px] text-muted-foreground">
              Downloads the catalog zip only — use Run to execute an entry from it.
            </div>
          </div>
        ) : null}

        {src === "model" ? (
          <div className="space-y-1">
            <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Model</span>
            <VersionSelect
              value={model}
              versions={props.catalogModels}
              loading={props.loadingCatalogModels}
              emptyLabel={
                props.loadingCatalogModels
                  ? "Loading models…"
                  : props.catalogModels.length
                    ? "Select model…"
                    : "No models"
              }
              onChange={(v) => onPatch({ model: v })}
            />
            <div className="text-[10px] text-muted-foreground">
              Syncs model files from S3 when the recipe runs (materialize only).
            </div>
          </div>
        ) : null}

        {src === "custom" ? (
          <div className="space-y-2">
            <div className="space-y-1">
              <span className="text-[10px] text-muted-foreground uppercase tracking-wide">
                Upload or pick from tmp
              </span>
              <div className="flex flex-wrap gap-1.5 items-center">
                <button
                  type="button"
                  className={btnGhost}
                  disabled={uploading}
                  onClick={() => customFileRef.current?.click()}
                >
                  {uploading ? "Uploading…" : "Upload file…"}
                </button>
                <input
                  ref={customFileRef}
                  type="file"
                  accept=".bat,.cmd,.ps1,.exe,.sh,.bash,.zip"
                  className="hidden"
                  onChange={(e) => void handleLocalUpload(e.target.files?.[0] || null)}
                />
                <select
                  className={cn(selectClass, "flex-1 min-w-[12rem]")}
                  value={String(p.uploadId || "")}
                  disabled={props.loadingUploads || uploading}
                  onChange={(e) => {
                    const id = e.target.value;
                    const meta = props.scriptUploads.find((u) => u.upload_id === id);
                    if (meta) applyUploadMeta(meta);
                    else onPatch({ uploadId: "", uploadFilename: "", uploadSha256: "", entry: "", file: "" });
                  }}
                >
                  <option value="">
                    {props.loadingUploads
                      ? "Loading tmp uploads…"
                      : props.scriptUploads.length
                        ? "Select tmp upload…"
                        : "No tmp uploads"}
                  </option>
                  {props.scriptUploads.map((u) => (
                    <option key={u.upload_id} value={u.upload_id}>
                      {u.filename} · {u.upload_id.slice(0, 8)}
                    </option>
                  ))}
                </select>
                <button type="button" className={btnGhost} onClick={() => props.onRefreshUploads()}>
                  Refresh
                </button>
              </div>
            </div>
            {p.uploadId ? (
              <div className="space-y-1">
                <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Entry</span>
                <select
                  className={selectClass}
                  value={String(p.entry || "")}
                  onChange={(e) => onPatch({ entry: e.target.value, file: e.target.value })}
                >
                  <option value="">{entryOptions.length ? "Select entry…" : "No entries"}</option>
                  {entryOptions.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            <div className="text-[10px] text-muted-foreground leading-relaxed">
              After Publish this file moves to system catalog storage; script refs update automatically. Until then
              it stays in tmp (external cleanup).
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  if (step.kind === "installator_install") {
    return (
      <div className="space-y-1">
        <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Version</span>
        <VersionSelect
          value={version}
          versions={downloadedVersions}
          emptyLabel={downloadedEmptyLabel}
          onChange={(v) => onPatch({ version: v, file: "" })}
        />
        {version ? (
          <div className="text-[10px] text-muted-foreground">InjectoSetup.exe · /SILENT /NORESTART</div>
        ) : null}
      </div>
    );
  }

  if (step.kind === "package_rename" || step.kind === "package_ml") {
    return (
      <div className="space-y-1">
        <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Package</span>
        <PackageSelect
          value={String(p.packageRef || "")}
          options={props.pkgOptions}
          loading={props.loadingPkgs}
          onChange={(v) => onPatch({ packageRef: v })}
          hintKeys={step.kind === "package_ml" ? ["1.7.0.51", "2.7.3.5"] : ["injecto-helpers"]}
        />
      </div>
    );
  }

  if (step.kind === "registry_ai") {
    return (
      <div className="space-y-1">
        <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Mode</span>
        <select className={selectClass} value={p.option || "None"} onChange={(e) => onPatch({ option: e.target.value })}>
          {AI_MODES.map((m) => (
            <option key={m.label} value={m.label}>
              {m.label}
            </option>
          ))}
        </select>
      </div>
    );
  }

  if (step.kind === "registry_preset") {
    return (
      <div className="space-y-1">
        <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Preset</span>
        <select
          className={selectClass}
          value={p.option || PRESETS[0]}
          onChange={(e) => onPatch({ option: e.target.value })}
        >
          {PRESETS.map((preset) => (
            <option key={preset} value={preset}>
              {preset}
            </option>
          ))}
        </select>
      </div>
    );
  }

  if (step.kind === "registry_bf") {
    return (
      <div className="space-y-1">
        <span className="text-[10px] text-muted-foreground uppercase tracking-wide">BF mode</span>
        <select
          className={selectClass}
          value={p.option || "FrameStore"}
          onChange={(e) => onPatch({ option: e.target.value })}
        >
          {BF_MODES.map((m) => (
            <option key={m.label} value={m.label}>
              {m.label}
            </option>
          ))}
        </select>
      </div>
    );
  }

  if (step.kind === "run") {
    const available = availableRunSourcesBefore(props.steps, props.stepIndex);
    const availableIds = new Set(available.map((a) => a.source));
    let source: RunSource | "" =
      p.source === "package" || p.source === "custom" || p.source === "version" || p.source === "catalog"
        ? p.source
        : "";
    if (source && !availableIds.has(source)) source = "";
    if (!source && available.length === 1) source = available[0].source;

    const pkgsAbove = downloadedPackagesBefore(props.steps, props.stepIndex);
    const customsAbove = downloadedCustomsBefore(props.steps, props.stepIndex);
    const catalogsAbove = downloadedCatalogsBefore(props.steps, props.stepIndex);
    const allowedPkgKeys = pkgsAbove.map((x) => x.packageRef);
    const packageEntries = props.pkgOptions
      .filter((o) => allowedPkgKeys.includes(o.package_key) || allowedPkgKeys.includes(o.command_ref))
      .filter((o) => !p.packageRef || o.package_key === p.packageRef || o.command_ref === p.packageRef)
      .map((o) => o.entry_relative_path);
    const customMeta = customsAbove.find((c) => c.uploadId === p.uploadId);
    const customEntries = customMeta?.entry
      ? [customMeta.entry]
      : props.scriptUploads.find((u) => u.upload_id === p.uploadId)?.entries.map((e) => e.entry_relative_path) ||
        [];

    if (!available.length) {
      return (
        <div className="text-[10px] text-muted-foreground font-mono">
          Add a Download (catalog, version, package, or Custom User File) above before Run. Model downloads are
          materialize-only.
        </div>
      );
    }

    return (
      <div className="space-y-2">
        <div className="space-y-1">
          <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Source</span>
          <select
            className={selectClass}
            value={source}
            onChange={(e) =>
              onPatch({
                source: e.target.value as RunSource,
                file: "",
                entry: "",
                packageRef: "",
                catalogRoot: "",
                catalogPrefix: "",
                catalogKind: undefined,
                catalogLabel: "",
                uploadId: "",
                version: "",
              })
            }
          >
            <option value="">Select downloaded source…</option>
            {available.map((a) => (
              <option key={a.source} value={a.source}>
                {a.label}
              </option>
            ))}
          </select>
        </div>
        {source === "version" ? (
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Version</span>
              <VersionSelect
                value={version}
                versions={downloadedVersions}
                emptyLabel={downloadedEmptyLabel}
                onChange={(v) => onPatch({ version: v, file: "", source: "version" })}
              />
            </div>
            <div className="space-y-1">
              <span className="text-[10px] text-muted-foreground uppercase tracking-wide">File</span>
              <FileSelect
                value={String(p.file || "")}
                files={files}
                loading={loadingFiles}
                version={version}
                onChange={(f) => onPatch({ file: f })}
              />
            </div>
          </div>
        ) : null}
        {source === "package" ? (
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Package</span>
              <PackageKeySelect
                value={String(p.packageRef || "")}
                options={props.pkgOptions}
                loading={props.loadingPkgs}
                allowedKeys={allowedPkgKeys}
                emptyLabel={
                  allowedPkgKeys.length ? "Select downloaded package…" : "Add Download (package) above…"
                }
                onChange={(k) => onPatch({ packageRef: k, file: "", entry: "", source: "package" })}
              />
            </div>
            <div className="space-y-1">
              <span className="text-[10px] text-muted-foreground uppercase tracking-wide">File</span>
              <select
                className={selectClass}
                value={String(p.file || "")}
                disabled={!p.packageRef || !packageEntries.length}
                onChange={(e) => onPatch({ file: e.target.value, entry: e.target.value })}
              >
                <option value="">{packageEntries.length ? "Select entry…" : "No entries"}</option>
                {[...new Set(packageEntries)].map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ) : null}
        {source === "catalog" ? (
          <CatalogRunFields
            catalogs={catalogsAbove}
            pkgOptions={props.pkgOptions}
            catalogRoot={String(p.catalogRoot || "")}
            catalogPrefix={String(p.catalogPrefix || "")}
            file={String(p.file || "")}
            onPatch={onPatch}
          />
        ) : null}
        {source === "custom" ? (
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Upload</span>
              <select
                className={selectClass}
                value={String(p.uploadId || "")}
                disabled={!customsAbove.length}
                onChange={(e) => {
                  const id = e.target.value;
                  const hit = customsAbove.find((c) => c.uploadId === id);
                  onPatch({
                    source: "custom",
                    uploadId: id,
                    file: hit?.entry || "",
                    entry: hit?.entry || "",
                    uploadFilename: hit?.filename,
                    uploadSha256: hit?.sha256,
                    uploadSizeBytes: hit?.sizeBytes,
                  });
                }}
              >
                <option value="">
                  {customsAbove.length ? "Select downloaded custom file…" : "Add Download (Custom User File) above…"}
                </option>
                {customsAbove.map((c) => (
                  <option key={c.uploadId} value={c.uploadId}>
                    {c.filename}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <span className="text-[10px] text-muted-foreground uppercase tracking-wide">File</span>
              <select
                className={selectClass}
                value={String(p.file || p.entry || "")}
                disabled={!p.uploadId || !customEntries.length}
                onChange={(e) => onPatch({ file: e.target.value, entry: e.target.value })}
              >
                <option value="">{customEntries.length ? "Select entry…" : "No entries"}</option>
                {customEntries.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ) : null}
        <div className="space-y-1">
          <span className="text-[10px] text-muted-foreground uppercase tracking-wide">Argv (optional)</span>
          <input
            className={selectClass}
            value={p.argv || ""}
            onChange={(e) => onPatch({ argv: e.target.value })}
            placeholder="e.g. /quiet --flag value"
          />
        </div>
      </div>
    );
  }

  return null;
}

function sanitizeFlow(steps: FlowStep[]): FlowStep[] {
  let changed = false;
  const next = steps.map((step, index) => {
    if (!stepUsesDownloadedVersion(step)) return step;
    const allowed = new Set(downloadedVersionsBefore(steps, index));
    const v = String(step.params.version || "").trim();
    if (!v || allowed.has(v)) return step;
    changed = true;
    return { ...step, params: { ...step.params, version: "", file: "" } };
  });
  return changed ? next : steps;
}

function updateFlow(updater: (prev: FlowStep[]) => FlowStep[]) {
  return (prev: FlowStep[]) => sanitizeFlow(updater(prev));
}

function hostInstanceId(h: HostListItem): string {
  const ec2 = String(h.ec2_instance_id || "").trim();
  if (ec2) return ec2;
  return String(h.agent_id || "").trim();
}

function formatHostOptionLabel(h: HostListItem): string {
  const name = String(h.display_hostname || "").trim();
  const instanceId = hostInstanceId(h);
  const plat = String(h.commands_platform || h.os_family || "").trim();
  const parts: string[] = [];
  if (name) parts.push(name);
  if (instanceId && instanceId !== name) parts.push(instanceId);
  if (!parts.length && instanceId) parts.push(instanceId);
  if (h.internal_ip) parts.push(h.internal_ip);
  if (h.public_ip && h.public_ip !== h.internal_ip) parts.push(h.public_ip);
  if (plat) parts.push(plat);
  if (h.injecto?.injecto_version) parts.push(`Injecto ${h.injecto.injecto_version}`);
  return parts.join(" · ") || h.agent_id;
}

function hostMatchesSearch(h: HostListItem, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const hay = [
    h.display_hostname,
    h.agent_id,
    h.ec2_instance_id,
    h.internal_ip,
    h.public_ip,
    h.commands_platform,
    h.os_family,
    h.injecto?.injecto_version,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return hay.includes(q);
}

function TargetHostPicker({
  hosts,
  value,
  onChange,
}: {
  hosts: HostListItem[];
  value: string;
  onChange: (agentId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const selected = hosts.find((h) => h.agent_id === value) || null;
  const filtered = useMemo(() => hosts.filter((h) => hostMatchesSearch(h, query)), [hosts, query]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const t = window.setTimeout(() => searchRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "w-full bg-muted/40 border border-border rounded px-2 py-1.5 text-sm font-mono text-left",
          "flex items-center justify-between gap-2 hover:border-border/80",
        )}
      >
        <span className={cn("truncate", !selected && "text-muted-foreground")}>
          {selected ? formatHostOptionLabel(selected) : "Select…"}
        </span>
        <span className="text-muted-foreground/60 shrink-0 text-[10px]">{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div className="absolute z-40 mt-1 w-full min-w-[min(100%,28rem)] max-w-[40rem] rounded border border-border bg-card shadow-xl overflow-hidden">
          <div className="p-2 border-b border-border/60 bg-muted/20">
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search hostname, instance id, IP…"
              className="w-full bg-muted/40 border border-border rounded px-2 py-1.5 text-sm font-mono"
            />
          </div>
          <ul role="listbox" className="max-h-64 overflow-y-auto py-1">
            {filtered.length === 0 ? (
              <li className="px-3 py-2 text-xs font-mono text-muted-foreground">No hosts match</li>
            ) : (
              filtered.map((h) => {
                const active = h.agent_id === value;
                return (
                  <li key={h.agent_id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={active}
                      onClick={() => {
                        onChange(h.agent_id);
                        setOpen(false);
                      }}
                      className={cn(
                        "w-full text-left px-3 py-1.5 text-sm font-mono truncate",
                        active ? "bg-muted text-foreground" : "text-foreground/90 hover:bg-muted/50",
                      )}
                    >
                      {formatHostOptionLabel(h)}
                    </button>
                  </li>
                );
              })
            )}
          </ul>
          <div className="px-3 py-1.5 border-t border-border/50 text-[10px] font-mono text-muted-foreground">
            {filtered.length}/{hosts.length} hosts
          </div>
        </div>
      )}
    </div>
  );
}

export function InjectoInstallPage() {
  usePageTitle("Script Maker", "Build multi-step scripts and publish packages for any host OS");
  const [searchParams] = useSearchParams();
  const agentIdFromUrl = (searchParams.get("agent_id") || "").trim();
  const [hosts, setHosts] = useState<HostListItem[]>([]);
  const [agentId, setAgentId] = useState(agentIdFromUrl);
  const [steps, setSteps] = useState<FlowStep[]>([]);
  const [pkgOptions, setPkgOptions] = useState<PackageCommandOption[]>([]);
  const [versions, setVersions] = useState<string[]>([]);
  const [runnablesByVersion, setRunnablesByVersion] = useState<Record<string, string[]>>({});
  const [loadingRunnables, setLoadingRunnables] = useState<Record<string, boolean>>({});
  const runnablesFetchRef = useRef<Record<string, "loading" | "done">>({});
  const [loadingPkgs, setLoadingPkgs] = useState(false);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitPhase, setSubmitPhase] = useState<"idle" | "creating">("idle");
  const [error, setError] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [recipeName, setRecipeName] = useState("");
  const [ioNotice, setIoNotice] = useState<string | null>(null);
  const [scriptUploads, setScriptUploads] = useState<ScriptUploadMeta[]>([]);
  const [loadingUploads, setLoadingUploads] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishPlatform, setPublishPlatform] = useState("win");
  const [publishVersion, setPublishVersion] = useState("1.0.0");
  const [publishDisruptive, setPublishDisruptive] = useState(true);
  const [requireApproval, setRequireApproval] = useState(true);
  const importInputRef = useRef<HTMLInputElement>(null);
  const draftRestoredRef = useRef(false);
  const [draftHydrated, setDraftHydrated] = useState(false);

  const selectedHost = hosts.find((h) => h.agent_id === agentId) || null;
  const hostPlatform = String(selectedHost?.commands_platform || selectedHost?.os_family || "win");
  const windowsHost = isWindowsHostPlatform(hostPlatform);
  const showInjectoPack = windowsHost && Boolean(selectedHost && isInjectoHost(selectedHost));
  const palette = useMemo(() => paletteForContext({ showInjectoPack }), [showInjectoPack]);
  const tmpUploadIds = useMemo(() => collectTmpUploadIds(steps), [steps]);

  useEffect(() => {
    if (windowsHost) {
      setPublishPlatform("win");
      setRequireApproval(true);
    } else {
      const plat = String(hostPlatform || "").trim();
      setPublishPlatform(plat === "AL2023" || /linux/i.test(plat) ? "AL2023" : "cross");
      setRequireApproval(false);
    }
  }, [windowsHost, hostPlatform]);

  useEffect(() => {
    if (agentIdFromUrl) setAgentId(agentIdFromUrl);
  }, [agentIdFromUrl]);

  useEffect(() => {
    if (draftRestoredRef.current) return;
    draftRestoredRef.current = true;
    const draft = loadScriptDraft();
    if (draft) {
      if (draft.name) setRecipeName(draft.name);
      if (draft.steps.length) setSteps(sanitizeFlow(draft.steps));
      if (!agentIdFromUrl && draft.agentId) setAgentId(draft.agentId);
    }
    setDraftHydrated(true);
  }, [agentIdFromUrl]);

  useEffect(() => {
    if (!draftHydrated) return;
    try {
      saveScriptDraft(buildScriptDocument({ name: recipeName, steps, agentId }));
    } catch {
      // localStorage may be unavailable; ignore
    }
  }, [draftHydrated, recipeName, steps, agentId]);

  useEffect(() => {
    fetchHosts()
      .then((r) => {
        setHosts(r.hosts || []);
        setAgentId((prev) => {
          if (agentIdFromUrl) return agentIdFromUrl;
          if (prev) return prev;
          const list = r.hosts || [];
          return list[0]?.agent_id || "";
        });
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [agentIdFromUrl]);

  const reloadPackages = useCallback(async () => {
    if (!agentId) return;
    setLoadingPkgs(true);
    try {
      const { options } = await loadPackageCommandOptions(agentId, hostPlatform);
      setPkgOptions(options);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingPkgs(false);
    }
  }, [agentId, hostPlatform]);

  const reloadVersions = useCallback(async () => {
    setLoadingVersions(true);
    setError(null);
    try {
      const r = await fetchInstallatorVersions();
      setVersions(Array.isArray(r.versions) ? r.versions : []);
    } catch (e) {
      setVersions([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingVersions(false);
    }
  }, []);

  const reloadModels = useCallback(async () => {
    setLoadingModels(true);
    try {
      const r = await fetchInstallatorModels();
      setModels(Array.isArray(r.models) ? r.models : []);
    } catch (e) {
      setModels([]);
      // Models are optional for version-only recipes; keep soft failure.
      console.warn("[injecto] models list failed", e);
    } finally {
      setLoadingModels(false);
    }
  }, []);

  const reloadUploads = useCallback(async () => {
    setLoadingUploads(true);
    try {
      const r = await fetchScriptUploads();
      setScriptUploads(Array.isArray(r.uploads) ? r.uploads : []);
    } catch (e) {
      setScriptUploads([]);
      console.warn("[injecto] script-uploads list failed", e);
    } finally {
      setLoadingUploads(false);
    }
  }, []);

  const ensureRunnables = useCallback((version: string) => {
    const v = String(version || "").trim();
    if (!v) return;
    if (runnablesFetchRef.current[v]) return;
    runnablesFetchRef.current[v] = "loading";
    setLoadingRunnables((prev) => ({ ...prev, [v]: true }));
    void (async () => {
      try {
        const r = await fetchInstallatorVersionFiles(v);
        const files = (Array.isArray(r.files) ? r.files : []).filter(isRunnableCandidate);
        runnablesFetchRef.current[v] = "done";
        setRunnablesByVersion((prev) => ({ ...prev, [v]: files }));
      } catch (e) {
        delete runnablesFetchRef.current[v];
        setRunnablesByVersion((prev) => ({ ...prev, [v]: [] }));
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoadingRunnables((prev) => ({ ...prev, [v]: false }));
      }
    })();
  }, []);

  useEffect(() => {
    void reloadPackages();
  }, [reloadPackages]);

  useEffect(() => {
    void reloadVersions();
  }, [reloadVersions]);

  useEffect(() => {
    void reloadModels();
  }, [reloadModels]);

  useEffect(() => {
    void reloadUploads();
  }, [reloadUploads]);

  function addCommand(kind: CommandKind) {
    setSteps(updateFlow((prev) => [...prev, createFlowStep(kind)]));
    setJobId(null);
  }

  function patchStep(id: string, patch: Partial<FlowStep>) {
    setSteps(updateFlow((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s))));
  }

  function patchParams(id: string, patch: Partial<FlowStepParams>) {
    setSteps(
      updateFlow((prev) =>
        prev.map((s) => (s.id === id ? { ...s, params: { ...s.params, ...patch } } : s)),
      ),
    );
  }

  function removeStep(id: string) {
    setSteps(updateFlow((prev) => prev.filter((s) => s.id !== id)));
  }

  async function handleStart() {
    if (!agentId) {
      setError("Select a target host.");
      return;
    }
    if (flowUsesInjectoOnlySteps(steps) && !showInjectoPack) {
      setError("This script has Injecto-only steps; select a Windows Injecto host or remove those steps.");
      return;
    }
    setSubmitting(true);
    setSubmitPhase("creating");
    setError(null);
    setJobId(null);
    try {
      const outSteps = await compileFlow(steps, {
        agentId,
        pkgOptions,
      });
      const approvalOn = windowsHost && requireApproval;
      const resp = await createInjectoRecipeJob({
        type: "injecto_recipe",
        recipe_name: recipeName || undefined,
        targets: { agent_ids: [agentId] },
        steps: outSteps,
        policy: {
          require_user_approval: approvalOn,
          ...(approvalOn
            ? {
                user_approval_prompt: {
                  title: recipeName || "Script recipe",
                  description: "See step list on the agent approval prompt.",
                },
              }
            : {}),
        },
        disruptive: publishDisruptive || flowUsesInjectoOnlySteps(steps),
      });
      setJobId(resp.job_id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
      setSubmitPhase("idle");
    }
  }

  function refreshAll() {
    void reloadVersions();
    void reloadModels();
    void reloadPackages();
    void reloadUploads();
    runnablesFetchRef.current = {};
    setRunnablesByVersion({});
    for (const s of steps) {
      const v = String(s.params.version || "").trim();
      if (v) ensureRunnables(v);
    }
  }

  function applyParsedScript(parsed: { name: string; agentId: string; steps: FlowStep[] }, notice: string) {
    setRecipeName(parsed.name);
    setSteps(sanitizeFlow(parsed.steps));
    if (parsed.agentId) setAgentId(parsed.agentId);
    setJobId(null);
    setError(null);
    setIoNotice(notice);
    for (const s of parsed.steps) {
      const v = String(s.params.version || "").trim();
      if (v) ensureRunnables(v);
    }
  }

  async function handlePublishUploads() {
    const ids = collectTmpUploadIds(steps);
    if (!ids.length) {
      setError("No tmp Custom User File refs to publish.");
      return;
    }
    setPublishing(true);
    setError(null);
    try {
      let next = steps;
      const published: string[] = [];
      for (const uploadId of ids) {
        const meta =
          scriptUploads.find((u) => u.upload_id === uploadId) ||
          next
            .map((s) => s.params)
            .find((p) => p.uploadId === uploadId);
        const defaultKey =
          (meta && "filename" in meta && meta.filename
            ? String(meta.filename).replace(/\.[^.]+$/, "")
            : "") ||
          (meta && "uploadFilename" in meta ? String(meta.uploadFilename || "") : "") ||
          uploadId;
        const suggested = defaultKey
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 48);
        const packageKey = window.prompt(`Package key for upload ${uploadId.slice(0, 8)}…`, suggested || uploadId);
        if (!packageKey) {
          setIoNotice("Publish cancelled.");
          return;
        }
        let result;
        const publishBody = {
          package_key: packageKey.trim(),
          platform: publishPlatform,
          package_version: publishVersion.trim() || "1.0.0",
          disruptive: publishDisruptive,
        };
        try {
          result = await publishScriptUpload(uploadId, publishBody);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (msg === "package_exists") {
            const ok = window.confirm(`Package “${packageKey.trim()}” already exists. Overwrite?`);
            if (!ok) return;
            result = await publishScriptUpload(uploadId, { ...publishBody, overwrite: true });
          } else {
            throw e;
          }
        }
        const entryHint =
          (result.entries && result.entries[0] && result.entries[0].entry_relative_path) ||
          undefined;
        next = rewriteUploadToPackage(next, uploadId, result.package_key, entryHint);
        published.push(
          `${result.package_key}@${result.package_version || publishVersion} (${result.catalog_scope || result.platform})`,
        );
      }
      setSteps(sanitizeFlow(next));
      saveScriptDraft(buildScriptDocument({ name: recipeName, steps: next, agentId }));
      await reloadPackages();
      await reloadUploads();
      setIoNotice(`Published to catalog: ${published.join(", ")}. Script refs updated.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPublishing(false);
    }
  }

  function handleExportScript() {
    try {
      if (!steps.length) {
        setError("Add at least one command before exporting.");
        return;
      }
      const doc = buildScriptDocument({ name: recipeName, steps, agentId });
      downloadScriptJson(doc);
      setError(null);
      setIoNotice(`Exported ${doc.flow.steps.length} step(s) as JSON.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  function handleImportClick() {
    importInputRef.current?.click();
  }

  async function handleImportFile(file: File | null) {
    if (!file) return;
    try {
      const parsed = await readScriptFile(file);
      applyParsedScript(parsed, `Imported ${parsed.steps.length} step(s) from ${file.name}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setIoNotice(null);
    } finally {
      if (importInputRef.current) importInputRef.current.value = "";
    }
  }

  return (
    <div className="p-4 max-w-5xl mx-auto space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-lg font-semibold">Script + Package Maker</h1>
          <p className="text-xs text-muted-foreground mt-1">
            Build a sequential script for any host. Publish custom uploads into the commands catalog. One-shot catalog
            runs stay on Hosts → Deploy Package.
          </p>
        </div>
        <Link to="/hosts/all" className="text-[11px] font-mono text-muted-foreground hover:text-foreground no-underline">
          ← Hosts
        </Link>
      </div>

      <div className="space-y-3">
        <label className="text-xs space-y-1 block">
          <span className="text-muted-foreground font-mono">Target host</span>
          <TargetHostPicker hosts={hosts} value={agentId} onChange={setAgentId} />
        </label>

        {selectedHost && (
          <div className="text-[11px] font-mono text-muted-foreground border border-border/40 rounded px-3 py-2 bg-muted/20 flex flex-wrap gap-x-3 gap-y-1">
            <span>
              Platform: {hostPlatform || "—"}
              {windowsHost ? " (Windows)" : " (no agent-ui approval)"}
            </span>
            <span>Instance: {hostInstanceId(selectedHost) || "—"}</span>
            {selectedHost.injecto?.present || selectedHost.injecto?.injecto_version ? (
              <span>
                Injecto {selectedHost.injecto.injecto_version || "—"} · ML {selectedHost.injecto.medialook_version || "—"} ·
                BF {selectedHost.injecto.bluefish_mode || "—"} · GPUs {selectedHost.injecto.nvidia_gpu_count ?? 0}
              </span>
            ) : null}
          </div>
        )}

        <label className="text-xs space-y-1 block max-w-xl">
          <span className="text-muted-foreground font-mono">Recipe name (optional)</span>
          <input
            className="w-full bg-muted/40 border border-border rounded px-2 py-1.5 text-sm font-mono"
            value={recipeName}
            onChange={(e) => setRecipeName(e.target.value)}
            placeholder="e.g. weekend patch / disk cleanup chain"
          />
        </label>
      </div>

      <div className="space-y-2">
        <div className="text-[10px] font-mono uppercase tracking-wide text-muted-foreground">Add command</div>
        <div className="flex flex-wrap gap-1.5">
          {palette.core.map((cmd) => (
            <button
              key={`core-${cmd.kind}`}
              type="button"
              title={cmd.description}
              onClick={() => addCommand(cmd.kind)}
              className={cn(
                "px-2 py-1 text-[11px] font-mono rounded border border-border/60 bg-muted/25",
                "text-foreground/90 hover:bg-muted/50 hover:border-border",
              )}
            >
              + {cmd.label}
            </button>
          ))}
        </div>
        {palette.injecto.length > 0 && (
          <>
            <div className="text-[10px] font-mono uppercase tracking-wide text-muted-foreground pt-1">
              Injecto pack (Windows)
            </div>
            <div className="flex flex-wrap gap-1.5">
              {palette.injecto.map((cmd) => (
                <button
                  key={`injecto-${cmd.kind}`}
                  type="button"
                  title={cmd.description}
                  onClick={() => addCommand(cmd.kind)}
                  className={cn(
                    "px-2 py-1 text-[11px] font-mono rounded border border-border/60 bg-muted/25",
                    "text-foreground/90 hover:bg-muted/50 hover:border-border",
                  )}
                >
                  + {cmd.label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[10px] font-mono uppercase tracking-wide text-muted-foreground">
            Flow ({steps.filter((s) => s.enabled).length}/{steps.length} enabled)
          </div>
        </div>

        {!steps.length ? (
          <div className="rounded-md border border-dashed border-border/50 px-4 py-8 text-center text-xs text-muted-foreground font-mono">
            Add a command from the palette to start building the flow.
          </div>
        ) : (
          <ol className="space-y-2">
            {steps.map((step, index) => (
              <li
                key={step.id}
                className={cn(
                  "rounded-md border border-border/50 bg-muted/15 px-3 py-2.5 space-y-2",
                  !step.enabled && "opacity-50",
                )}
              >
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[10px] font-mono text-muted-foreground w-5 shrink-0">{index + 1}</span>
                    <label className="flex items-center gap-1.5 text-xs font-mono shrink-0">
                      <input
                        type="checkbox"
                        checked={step.enabled}
                        onChange={(e) => patchStep(step.id, { enabled: e.target.checked })}
                      />
                      <span className="text-foreground">{step.title}</span>
                    </label>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      className={btnGhost}
                      disabled={index === 0}
                      onClick={() => setSteps(updateFlow((prev) => moveStep(prev, step.id, -1)))}
                      title="Move up"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className={btnGhost}
                      disabled={index === steps.length - 1}
                      onClick={() => setSteps(updateFlow((prev) => moveStep(prev, step.id, 1)))}
                      title="Move down"
                    >
                      ↓
                    </button>
                    <button type="button" className={btnGhost} onClick={() => removeStep(step.id)} title="Remove">
                      Remove
                    </button>
                  </div>
                </div>
                <StepParamsEditor
                  step={step}
                  stepIndex={index}
                  steps={steps}
                  catalogVersions={versions}
                  loadingCatalogVersions={loadingVersions}
                  catalogModels={models}
                  loadingCatalogModels={loadingModels}
                  downloadedVersions={downloadedVersionsBefore(steps, index)}
                  pkgOptions={pkgOptions}
                  loadingPkgs={loadingPkgs}
                  runnablesByVersion={runnablesByVersion}
                  loadingRunnables={loadingRunnables}
                  ensureRunnables={ensureRunnables}
                  scriptUploads={scriptUploads}
                  loadingUploads={loadingUploads}
                  onRefreshUploads={() => void reloadUploads()}
                  showInjectoPack={showInjectoPack}
                  onPatch={(patch) => patchParams(step.id, patch)}
                />
              </li>
            ))}
          </ol>
        )}
      </div>

      {error && <div className="text-sm text-red-400">{error}</div>}
      {ioNotice && !error && <div className="text-sm text-muted-foreground font-mono">{ioNotice}</div>}
      {jobId && (
        <div className="text-sm text-emerald-400 font-mono">
          Queued job {jobId}.{" "}
          <Link to={`/jobs?job=${encodeURIComponent(jobId)}`} className="underline text-primary">
            Open Jobs
          </Link>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 border border-border/40 rounded-md p-3 bg-muted/10">
        <label className="text-xs space-y-1">
          <span className="text-muted-foreground font-mono">Publish platform</span>
          <select
            className={selectClass}
            value={publishPlatform}
            onChange={(e) => setPublishPlatform(e.target.value)}
          >
            <option value="win">win (commands/win/)</option>
            <option value="AL2023">AL2023 (commands/AL2023/)</option>
            <option value="cross">cross-platform (commands/*.zip)</option>
          </select>
        </label>
        <label className="text-xs space-y-1">
          <span className="text-muted-foreground font-mono">Package version</span>
          <input
            className={selectClass}
            value={publishVersion}
            onChange={(e) => setPublishVersion(e.target.value)}
            placeholder="1.0.0"
          />
        </label>
        <label className="flex items-start gap-2 text-xs text-muted-foreground cursor-pointer pt-5">
          <input
            type="checkbox"
            className="mt-0.5 accent-primary"
            checked={publishDisruptive}
            onChange={(e) => setPublishDisruptive(e.target.checked)}
          />
          <span>
            Mark published package disruptive (written into <code className="text-primary/80">commands.json</code>)
          </span>
        </label>
        {windowsHost ? (
          <label className="flex items-start gap-2 text-xs text-muted-foreground cursor-pointer pt-5">
            <input
              type="checkbox"
              className="mt-0.5 accent-primary"
              checked={requireApproval}
              onChange={(e) => setRequireApproval(e.target.checked)}
            />
            <span>Require agent-ui approval before run</span>
          </label>
        ) : (
          <p className="text-xs text-muted-foreground pt-5">
            Approval skipped on this OS (no agent-ui popup).
          </p>
        )}
      </div>

      <div className="flex gap-2 items-center flex-wrap">
        <button
          type="button"
          disabled={submitting || !agentId || !steps.some((s) => s.enabled)}
          onClick={() => void handleStart()}
          className={cn(
            "px-3 py-1.5 text-sm font-mono rounded border border-primary/40 bg-primary/20 text-primary",
            "hover:bg-primary/30 disabled:opacity-40",
          )}
        >
          {submitPhase === "creating" ? "Creating job…" : "Start recipe"}
        </button>
        <button
          type="button"
          disabled={publishing || !tmpUploadIds.length}
          onClick={() => void handlePublishUploads()}
          className="px-3 py-1.5 text-sm font-mono rounded border border-border bg-muted/40 text-muted-foreground hover:text-foreground disabled:opacity-40"
          title="Move tmp Custom User Files into the system catalog (platform + commands.json) and rewrite script refs"
        >
          {publishing ? "Publishing…" : "Publish uploads"}
        </button>
        <button
          type="button"
          disabled={!steps.length}
          onClick={handleExportScript}
          className="px-3 py-1.5 text-sm font-mono rounded border border-border bg-muted/40 text-muted-foreground hover:text-foreground disabled:opacity-40"
          title="Download the flow as a JSON file"
        >
          Export script
        </button>
        <button
          type="button"
          onClick={handleImportClick}
          className="px-3 py-1.5 text-sm font-mono rounded border border-border bg-muted/40 text-muted-foreground hover:text-foreground"
          title="Load a flow from a JSON file"
        >
          Import script
        </button>
        <input
          ref={importInputRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => void handleImportFile(e.target.files?.[0] || null)}
        />
        <button
          type="button"
          onClick={() => refreshAll()}
          className="px-3 py-1.5 text-sm font-mono rounded border border-border bg-muted/40 text-muted-foreground hover:text-foreground"
        >
          Refresh
        </button>
      </div>
    </div>
  );
}
