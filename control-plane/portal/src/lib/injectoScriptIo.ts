/** Persist / share Injecto Script Maker flows as JSON. */

import {
  COMMAND_PALETTE,
  type CommandKind,
  type FlowStep,
  type FlowStepParams,
} from "./injectoCommandCatalog";

export const INJECTO_SCRIPT_FORMAT = "injecto_script" as const;
/** v3: Download includes model; Run replaces custom_batch / installator_run. */
export const INJECTO_SCRIPT_VERSION = 3;
export const INJECTO_SCRIPT_DRAFT_KEY = "injecto_script_maker_draft_v3";

const KNOWN_KINDS = new Set<string>(COMMAND_PALETTE.map((c) => c.kind));

export type InjectoScriptDocument = {
  format: typeof INJECTO_SCRIPT_FORMAT;
  version: number;
  name: string;
  saved_at?: string;
  agent_id?: string;
  flow: {
    steps: FlowStep[];
  };
};

export type ParsedInjectoScript = {
  name: string;
  agentId: string;
  steps: FlowStep[];
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function sanitizeParams(raw: unknown): FlowStepParams {
  if (!isRecord(raw)) return {};
  const out: FlowStepParams = {};
  if (
    raw.downloadSource === "catalog" ||
    raw.downloadSource === "version" ||
    raw.downloadSource === "package" ||
    raw.downloadSource === "model" ||
    raw.downloadSource === "custom"
  ) {
    out.downloadSource = raw.downloadSource;
  }
  if (typeof raw.catalogRoot === "string") out.catalogRoot = raw.catalogRoot;
  if (typeof raw.catalogPrefix === "string") out.catalogPrefix = raw.catalogPrefix;
  if (raw.catalogKind === "object" || raw.catalogKind === "prefix") out.catalogKind = raw.catalogKind;
  if (typeof raw.catalogLabel === "string") out.catalogLabel = raw.catalogLabel;
  if (typeof raw.version === "string") out.version = raw.version;
  if (typeof raw.model === "string") out.model = raw.model;
  if (typeof raw.file === "string") out.file = raw.file;
  if (typeof raw.packageRef === "string") out.packageRef = raw.packageRef;
  if (typeof raw.option === "string") out.option = raw.option;
  if (raw.source === "version" || raw.source === "package" || raw.source === "custom" || raw.source === "catalog") {
    out.source = raw.source;
  }
  if (typeof raw.argv === "string") out.argv = raw.argv;
  if (typeof raw.uploadId === "string") out.uploadId = raw.uploadId;
  if (typeof raw.entry === "string") out.entry = raw.entry;
  if (typeof raw.uploadFilename === "string") out.uploadFilename = raw.uploadFilename;
  if (typeof raw.uploadSha256 === "string") out.uploadSha256 = raw.uploadSha256;
  if (typeof raw.uploadSizeBytes === "number" && Number.isFinite(raw.uploadSizeBytes)) {
    out.uploadSizeBytes = raw.uploadSizeBytes;
  }
  return out;
}

function sanitizeStep(raw: unknown, index: number): FlowStep {
  if (!isRecord(raw)) throw new Error(`Step ${index + 1} is invalid.`);
  const kind = String(raw.kind || "").trim();
  if (!KNOWN_KINDS.has(kind)) throw new Error(`Step ${index + 1}: unknown command “${kind || "?"}”.`);
  const def = COMMAND_PALETTE.find((c) => c.kind === kind)!;
  const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `${kind}-import-${index + 1}`;
  const title =
    typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : def.label;
  return {
    id,
    kind: kind as CommandKind,
    title,
    enabled: raw.enabled !== false,
    params: { ...def.defaultParams, ...sanitizeParams(raw.params) },
  };
}

export function buildScriptDocument(opts: {
  name: string;
  steps: FlowStep[];
  agentId?: string;
}): InjectoScriptDocument {
  return {
    format: INJECTO_SCRIPT_FORMAT,
    version: INJECTO_SCRIPT_VERSION,
    name: String(opts.name || "").trim(),
    saved_at: new Date().toISOString(),
    agent_id: opts.agentId ? String(opts.agentId).trim() || undefined : undefined,
    flow: {
      steps: opts.steps.map((s) => ({
        id: s.id,
        kind: s.kind,
        title: s.title,
        enabled: s.enabled,
        params: { ...s.params },
      })),
    },
  };
}

export function parseScriptDocument(raw: unknown): ParsedInjectoScript {
  if (!isRecord(raw)) throw new Error("Script file is not a JSON object.");

  let name = "";
  let agentId = "";
  let stepsRaw: unknown;

  if (raw.format === INJECTO_SCRIPT_FORMAT || isRecord(raw.flow)) {
    if (raw.format != null && raw.format !== INJECTO_SCRIPT_FORMAT) {
      throw new Error(`Unsupported script format “${String(raw.format)}”.`);
    }
    const ver = Number(raw.version);
    if (!Number.isFinite(ver) || ver !== INJECTO_SCRIPT_VERSION) {
      throw new Error(
        `Unsupported script version ${String(raw.version)} (need ${INJECTO_SCRIPT_VERSION}). Re-export from Script Maker.`,
      );
    }
    name = typeof raw.name === "string" ? raw.name.trim() : "";
    agentId = typeof raw.agent_id === "string" ? raw.agent_id.trim() : "";
    const flow = isRecord(raw.flow) ? raw.flow : null;
    stepsRaw = flow?.steps ?? raw.steps;
  } else if (Array.isArray(raw.steps)) {
    stepsRaw = raw.steps;
    name = typeof raw.name === "string" ? raw.name.trim() : "";
  } else if (Array.isArray(raw)) {
    stepsRaw = raw;
  } else {
    throw new Error("Script JSON must include flow.steps (or a steps array).");
  }

  if (!Array.isArray(stepsRaw)) throw new Error("Script steps must be an array.");
  const steps = stepsRaw.map((s, i) => sanitizeStep(s, i));
  return { name, agentId, steps };
}

export function scriptFilename(name: string): string {
  const base = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${base || "injecto-script"}.json`;
}

export function downloadScriptJson(doc: InjectoScriptDocument) {
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  const blob = new Blob([text], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = scriptFilename(doc.name);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function saveScriptDraft(doc: InjectoScriptDocument) {
  localStorage.setItem(INJECTO_SCRIPT_DRAFT_KEY, JSON.stringify(doc));
}

export function loadScriptDraft(): ParsedInjectoScript | null {
  try {
    const raw = localStorage.getItem(INJECTO_SCRIPT_DRAFT_KEY);
    if (!raw) return null;
    return parseScriptDocument(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function readScriptFile(file: File): Promise<ParsedInjectoScript> {
  const text = await file.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("Script file is not valid JSON.");
  }
  return parseScriptDocument(json);
}

/** After Publish: rewrite tmp upload refs → catalog package refs in the flow. */
export function rewriteUploadToPackage(
  steps: FlowStep[],
  uploadId: string,
  packageKey: string,
  entryHint?: string,
): FlowStep[] {
  const id = String(uploadId || "").trim();
  const key = String(packageKey || "").trim();
  if (!id || !key) return steps;
  return steps.map((s) => {
    const p = s.params || {};
    if (s.kind === "download" && p.downloadSource === "custom" && String(p.uploadId || "") === id) {
      return {
        ...s,
        params: {
          downloadSource: "package",
          packageRef: key,
          entry: entryHint || p.entry || p.file || "",
          file: entryHint || p.file || p.entry || "",
        },
      };
    }
    if (s.kind === "run" && p.source === "custom" && String(p.uploadId || "") === id) {
      return {
        ...s,
        params: {
          ...p,
          source: "package",
          packageRef: key,
          file: p.file || p.entry || entryHint || "",
          uploadId: undefined,
          uploadFilename: undefined,
          uploadSha256: undefined,
          uploadSizeBytes: undefined,
        },
      };
    }
    return s;
  });
}
