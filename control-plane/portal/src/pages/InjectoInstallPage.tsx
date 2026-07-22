import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  createInjectoRecipeJob,
  fetchHosts,
  fetchInstallatorVersionArtifactMeta,
  fetchInstallatorVersionFiles,
  fetchInstallatorVersions,
  type HostListItem,
} from "../api/client";
import {
  entryKindFromPath,
  formatPackageCommandOptionLabel,
  loadPackageCommandOptions,
  type PackageCommandOption,
} from "../lib/packageJob";
import { usePageTitle } from "../lib/pageTitle";
import { isInjectoHost } from "../lib/hostInventory";
import { cn } from "../lib/statusUi";

const PRESETS = [
  "Basketball NBA (3D)",
  "Basketball WNBA (3D)",
  "Soccer MLS (3D)",
  "Football NFL (3D)",
  "Tennis ATP (3D)",
  "Hockey (2D)",
  "Basketball (2D)",
];

const AI_MODES = [
  { label: "None", value: 0 },
  { label: "Single Machine", value: 1 },
  { label: "2Box Segmento", value: 2 },
  { label: "2Box Injecto", value: 3 },
];

const ML_PLUGINS = ["1.7.0.51", "2.7.3.5"];
const BF_MODES = [
  { label: "FrameStore", fifo: 0 },
  { label: "FIFO", fifo: 1 },
];

/** Legacy C# Installator Install() args — only for InjectoSetup. */
const INSTALLATOR_SILENT_ARGS = ["/SILENT", "/NORESTART"];

type StepKind =
  | "installator_download"
  | "installator_install"
  | "installator_run"
  | "package"
  | "registry_ai"
  | "registry_preset"
  | "registry_bf"
  | "package_ml";

type StepRow = {
  id: string;
  title: string;
  enabled: boolean;
  kind: StepKind;
  option: string;
};

const DEFAULT_STEPS: StepRow[] = [
  { id: "download", title: "Download", enabled: true, kind: "installator_download", option: "" },
  { id: "install", title: "Install (InjectoSetup)", enabled: false, kind: "installator_install", option: "" },
  { id: "rename", title: "Rename current version", enabled: false, kind: "package", option: "" },
  { id: "run", title: "Run", enabled: false, kind: "installator_run", option: "" },
  { id: "ai_mode", title: "Segmento / Injecto Mode", enabled: false, kind: "registry_ai", option: "None" },
  { id: "preset", title: "Preset", enabled: false, kind: "registry_preset", option: PRESETS[0] },
  { id: "ml_plugin", title: "ML Plugin", enabled: false, kind: "package_ml", option: ML_PLUGINS[1] },
  { id: "bf_mode", title: "BF Mode", enabled: true, kind: "registry_bf", option: "FrameStore" },
];

/** Run combo: exe/bat/cmd; Install owns InjectoSetup*; skip txt. */
function isRunnableCandidate(fileName: string): boolean {
  const name = String(fileName || "");
  const lower = name.toLowerCase();
  if (!name || lower.includes("injectosetup") || lower.includes(".txt")) return false;
  return lower.endsWith(".exe") || lower.endsWith(".bat") || lower.endsWith(".cmd");
}

function bfRegistryValues(fifo: number): Record<string, number> {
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

function buildInstallatorPackageStep(opts: {
  stepId: string;
  agentId: string;
  version: string;
  entryRelativePath: string;
  run: boolean;
  argvExtra?: string[];
  meta: {
    sha256: string;
    size_bytes: number;
    package_version?: string | null;
    artifact_path_suffix_template: string;
  };
}): Record<string, unknown> {
  const base = window.location.origin;
  const suffix =
    opts.meta.artifact_path_suffix_template ||
    `/api/v1/agents/{agent_id}/installator/versions/${encodeURIComponent(opts.version)}/bundle.zip`;
  const url = base + suffix.replace("{agent_id}", encodeURIComponent(opts.agentId));
  const rel = opts.entryRelativePath || ".";
  const stem = rel === "." ? "download" : rel.replace(/\.[^.]+$/, "");
  return {
    id: opts.stepId,
    op: "package_command",
    enabled: true,
    command_ref: `${opts.version}/${stem}`,
    package: {
      package_key: opts.version,
      package_version: opts.meta.package_version || null,
      artifact: {
        kind: "zip",
        url,
        sha256: opts.meta.sha256,
        size_bytes: opts.meta.size_bytes,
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

export function InjectoInstallPage() {
  usePageTitle("Injecto install");
  const [hosts, setHosts] = useState<HostListItem[]>([]);
  const [agentId, setAgentId] = useState("");
  const [steps, setSteps] = useState<StepRow[]>(DEFAULT_STEPS);
  const [pkgOptions, setPkgOptions] = useState<PackageCommandOption[]>([]);
  const [versions, setVersions] = useState<string[]>([]);
  const [runnables, setRunnables] = useState<string[]>([]);
  const [loadingPkgs, setLoadingPkgs] = useState(false);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [loadingRunnables, setLoadingRunnables] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [recipeName, setRecipeName] = useState("");

  const injectoHosts = useMemo(() => hosts.filter(isInjectoHost), [hosts]);
  const selectedHost = hosts.find((h) => h.agent_id === agentId) || null;
  const hostPlatform = String(selectedHost?.commands_platform || selectedHost?.os_family || "win");
  const selectedVersion = steps.find((s) => s.id === "download")?.option || "";

  useEffect(() => {
    fetchHosts()
      .then((r) => {
        setHosts(r.hosts || []);
        const first = (r.hosts || []).find(isInjectoHost);
        if (first) setAgentId(first.agent_id);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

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

  const loadRunnablesForVersion = useCallback(async (version: string) => {
    const v = String(version || "").trim();
    if (!v) {
      setRunnables([]);
      return;
    }
    setLoadingRunnables(true);
    try {
      const r = await fetchInstallatorVersionFiles(v);
      const files = Array.isArray(r.files) ? r.files : [];
      setRunnables(files.filter(isRunnableCandidate));
    } catch (e) {
      setRunnables([]);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingRunnables(false);
    }
  }, []);

  useEffect(() => {
    void reloadPackages();
  }, [reloadPackages]);

  useEffect(() => {
    void reloadVersions();
  }, [reloadVersions]);

  useEffect(() => {
    void loadRunnablesForVersion(selectedVersion);
  }, [selectedVersion, loadRunnablesForVersion]);

  function updateStep(id: string, patch: Partial<StepRow>) {
    setSteps((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }

  function onVersionSelected(version: string) {
    setSteps((prev) =>
      prev.map((s) => {
        if (s.id === "download") return { ...s, option: version };
        if (s.id === "run") return { ...s, option: "" };
        return s;
      }),
    );
  }

  function findOption(refOrKey: string): PackageCommandOption | null {
    const q = String(refOrKey || "").trim();
    if (!q) return null;
    return pkgOptions.find((o) => o.command_ref === q || o.package_key === q) || null;
  }

  async function handleStart() {
    if (!agentId) {
      setError("Select a target Injecto host.");
      return;
    }
    setSubmitting(true);
    setError(null);
    setJobId(null);
    try {
      const outSteps: Record<string, unknown>[] = [];
      let versionMeta: Awaited<ReturnType<typeof fetchInstallatorVersionArtifactMeta>> | null = null;

      async function ensureVersionMeta(version: string) {
        if (versionMeta && versionMeta.version === version) return versionMeta;
        versionMeta = await fetchInstallatorVersionArtifactMeta(version);
        return versionMeta;
      }

      const needsVersion =
        steps.some(
          (r) =>
            r.enabled &&
            (r.kind === "installator_download" ||
              r.kind === "installator_install" ||
              r.kind === "installator_run"),
        );
      if (needsVersion && !String(selectedVersion || "").trim()) {
        throw new Error("Select a Download version folder first.");
      }

      for (const row of steps) {
        if (!row.enabled) continue;
        if (row.kind === "installator_download") {
          const version = String(selectedVersion || "").trim();
          const meta = await ensureVersionMeta(version);
          outSteps.push(
            buildInstallatorPackageStep({
              stepId: row.id,
              agentId,
              version,
              entryRelativePath: ".",
              run: false,
              argvExtra: [],
              meta,
            }),
          );
        } else if (row.kind === "installator_install") {
          const version = String(selectedVersion || "").trim();
          const meta = await ensureVersionMeta(version);
          outSteps.push(
            buildInstallatorPackageStep({
              stepId: row.id,
              agentId,
              version,
              entryRelativePath: "InjectoSetup.exe",
              run: true,
              argvExtra: [...INSTALLATOR_SILENT_ARGS],
              meta,
            }),
          );
        } else if (row.kind === "installator_run") {
          const version = String(selectedVersion || "").trim();
          const runnable = String(row.option || "").trim();
          if (!runnable) throw new Error(`Select a file to run for step “${row.title}”.`);
          const meta = await ensureVersionMeta(version);
          outSteps.push(
            buildInstallatorPackageStep({
              stepId: row.id,
              agentId,
              version,
              entryRelativePath: runnable,
              run: true,
              argvExtra: [],
              meta,
            }),
          );
        } else if (row.kind === "package" || row.kind === "package_ml") {
          const choice = findOption(row.option);
          if (!choice) {
            throw new Error(`Select a package command for step “${row.title}”.`);
          }
          const base = window.location.origin;
          const suffix =
            choice.artifact_path_suffix_template ||
            `/api/v1/agents/{agent_id}/command-bundles/${encodeURIComponent(choice.package_key)}.zip`;
          const url = base + suffix.replace("{agent_id}", encodeURIComponent(agentId));
          outSteps.push({
            id: row.id,
            op: "package_command",
            enabled: true,
            command_ref: choice.command_ref,
            package: {
              package_key: choice.package_key,
              package_version: choice.package_version,
              artifact: {
                kind: "zip",
                url,
                sha256: choice.sha256,
                size_bytes: choice.size_bytes,
              },
            },
            entry: {
              relative_path: choice.entry_relative_path,
              kind: entryKindFromPath(choice.entry_relative_path),
              run: true,
            },
          });
        } else if (row.kind === "registry_ai") {
          const mode = AI_MODES.find((m) => m.label === row.option) || AI_MODES[0];
          outSteps.push({
            id: row.id,
            op: "registry_set",
            hive: "hkcu_injecto",
            values: { EnableAIKeying: mode.value },
          });
        } else if (row.kind === "registry_preset") {
          const selected = row.option || PRESETS[0];
          const presetType = selected.includes("(2D)") ? "2D" : "3D";
          const preset = selected.replace(/\s*\((2D|3D)\)\s*$/, "").trim();
          outSteps.push({
            id: row.id,
            op: "registry_set",
            hive: "hkcu_injecto",
            values: { Preset: preset, PresetType: presetType },
          });
        } else if (row.kind === "registry_bf") {
          const mode = BF_MODES.find((m) => m.label === row.option) || BF_MODES[0];
          outSteps.push({
            id: row.id,
            op: "registry_set",
            hive: "hkcu_injecto_bf",
            values: bfRegistryValues(mode.fifo),
          });
        }
      }
      if (!outSteps.length) throw new Error("Enable at least one step.");

      const resp = await createInjectoRecipeJob({
        type: "injecto_recipe",
        recipe_name: recipeName || undefined,
        targets: { agent_ids: [agentId] },
        steps: outSteps,
        policy: {
          require_user_approval: true,
          user_approval_prompt: {
            title: recipeName || "Injecto install recipe",
            description: `Operator queued ${outSteps.length} step(s) for this Injecto host.`,
          },
        },
        disruptive: true,
      });
      setJobId(resp.job_id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  }

  function refreshAll() {
    void reloadVersions();
    void reloadPackages();
    if (selectedVersion) void loadRunnablesForVersion(selectedVersion);
  }

  return (
    <div className="p-4 max-w-5xl mx-auto space-y-4">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-lg font-semibold">Injecto install recipe</h1>
          <p className="text-xs text-muted-foreground mt-1">
            Download a versions folder, optionally Install InjectoSetup, then Run an exe/bat/cmd. Local user approves in
            agent-ui.
          </p>
        </div>
        <Link to="/hosts/all" className="text-[11px] font-mono text-muted-foreground hover:text-foreground no-underline">
          ← Hosts
        </Link>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs space-y-1">
          <span className="text-muted-foreground font-mono">Target host</span>
          <select
            className="w-full bg-muted/40 border border-border rounded px-2 py-1.5 text-sm font-mono"
            value={agentId}
            onChange={(e) => setAgentId(e.target.value)}
          >
            <option value="">Select…</option>
            {(injectoHosts.length ? injectoHosts : hosts).map((h) => (
              <option key={h.agent_id} value={h.agent_id}>
                {h.display_hostname || h.agent_id}
                {h.injecto?.injecto_version ? ` · ${h.injecto.injecto_version}` : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs space-y-1">
          <span className="text-muted-foreground font-mono">Recipe name (optional)</span>
          <input
            className="w-full bg-muted/40 border border-border rounded px-2 py-1.5 text-sm font-mono"
            value={recipeName}
            onChange={(e) => setRecipeName(e.target.value)}
            placeholder="e.g. Zeev1 weekend patch"
          />
        </label>
      </div>

      {selectedHost?.injecto && (
        <div className="text-[11px] font-mono text-muted-foreground border border-border/40 rounded px-3 py-2 bg-muted/20">
          Host: {selectedHost.injecto.injecto_version || "—"} · ML {selectedHost.injecto.medialook_version || "—"} · BF{" "}
          {selectedHost.injecto.bluefish_mode || "—"} · GPUs {selectedHost.injecto.nvidia_gpu_count ?? 0}
        </div>
      )}

      <div className="rounded-md border border-border/50 overflow-hidden">
        <table className="w-full text-left text-xs font-mono">
          <thead className="bg-muted/40 text-muted-foreground">
            <tr>
              <th className="px-3 py-2 w-16">Do?</th>
              <th className="px-3 py-2">Step</th>
              <th className="px-3 py-2">Option</th>
            </tr>
          </thead>
          <tbody>
            {steps.map((row) => (
              <tr key={row.id} className="border-t border-border/30">
                <td className="px-3 py-2">
                  <input
                    type="checkbox"
                    checked={row.enabled}
                    onChange={(e) => updateStep(row.id, { enabled: e.target.checked })}
                  />
                </td>
                <td className="px-3 py-2 text-foreground">{row.title}</td>
                <td className="px-3 py-2">
                  {row.kind === "installator_download" && (
                    <select
                      className="w-full bg-muted/30 border border-border/50 rounded px-2 py-1"
                      value={row.option}
                      disabled={loadingVersions || !versions.length}
                      onChange={(e) => onVersionSelected(e.target.value)}
                    >
                      <option value="">
                        {loadingVersions ? "Loading versions…" : versions.length ? "Select version…" : "No versions"}
                      </option>
                      {versions.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  )}
                  {row.kind === "installator_install" && (
                    <span className="text-muted-foreground">
                      {selectedVersion ? `InjectoSetup.exe from ${selectedVersion}` : "Select version in Download…"}
                    </span>
                  )}
                  {row.kind === "installator_run" && (
                    <select
                      className="w-full bg-muted/30 border border-border/50 rounded px-2 py-1"
                      value={row.option}
                      disabled={!selectedVersion || loadingRunnables || !runnables.length}
                      onChange={(e) => updateStep(row.id, { option: e.target.value })}
                    >
                      <option value="">
                        {!selectedVersion
                          ? "Select version first…"
                          : loadingRunnables
                            ? "Loading runnables…"
                            : runnables.length
                              ? "Select exe/bat/cmd…"
                              : "No runnables"}
                      </option>
                      {runnables.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </select>
                  )}
                  {(row.kind === "package" || row.kind === "package_ml") && (
                    <select
                      className="w-full bg-muted/30 border border-border/50 rounded px-2 py-1"
                      value={row.option}
                      disabled={loadingPkgs || !pkgOptions.length}
                      onChange={(e) => updateStep(row.id, { option: e.target.value })}
                    >
                      <option value="">{loadingPkgs ? "Loading packages…" : "Select command…"}</option>
                      {pkgOptions.map((o) => (
                        <option key={o.command_ref} value={o.command_ref}>
                          {formatPackageCommandOptionLabel(o)}
                        </option>
                      ))}
                    </select>
                  )}
                  {row.kind === "registry_ai" && (
                    <select
                      className="w-full bg-muted/30 border border-border/50 rounded px-2 py-1"
                      value={row.option}
                      onChange={(e) => updateStep(row.id, { option: e.target.value })}
                    >
                      {AI_MODES.map((m) => (
                        <option key={m.label} value={m.label}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  )}
                  {row.kind === "registry_preset" && (
                    <select
                      className="w-full bg-muted/30 border border-border/50 rounded px-2 py-1"
                      value={row.option}
                      onChange={(e) => updateStep(row.id, { option: e.target.value })}
                    >
                      {PRESETS.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  )}
                  {row.kind === "registry_bf" && (
                    <select
                      className="w-full bg-muted/30 border border-border/50 rounded px-2 py-1"
                      value={row.option}
                      onChange={(e) => updateStep(row.id, { option: e.target.value })}
                    >
                      {BF_MODES.map((m) => (
                        <option key={m.label} value={m.label}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {error && <div className="text-sm text-red-400">{error}</div>}
      {jobId && (
        <div className="text-sm text-emerald-400 font-mono">
          Queued job {jobId}.{" "}
          <Link to="/jobs" className="underline text-primary">
            Open Jobs
          </Link>
        </div>
      )}

      <div className="flex gap-2">
        <button
          type="button"
          disabled={submitting || !agentId}
          onClick={() => void handleStart()}
          className={cn(
            "px-3 py-1.5 text-sm font-mono rounded border border-primary/40 bg-primary/20 text-primary",
            "hover:bg-primary/30 disabled:opacity-40",
          )}
        >
          {submitting ? "Queuing…" : "Start recipe"}
        </button>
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
