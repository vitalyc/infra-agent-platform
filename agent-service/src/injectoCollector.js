/**
 * Collect Injecto host configuration (GPU, Bluefish, MediaLook, Injecto version).
 * Windows-only; returns null on non-Windows so callers can omit the field.
 *
 * No PowerShell. Registry is read with reg.exe against HKU SIDs.
 */
const fs = require("fs");
const { fileVersionInfo } = require("./win32FileVersion");
const { collectNvidiaGpus, probeMinIntervalMs, queryRegistry, listInteractiveHkuSids } = require("./win32Probe");

const INJECTO_CLIENT_CANDIDATES = [
  "C:\\Dev\\pack\\3D\\InjectoClient_3D.exe",
  "C:\\Injecto\\3D\\InjectoClient_3D.exe",
  "C:\\Injecto\\InjectoClient.exe",
];

const ML_VERSION_DLL =
  "C:\\Program Files (x86)\\Medialooks\\MFormats SDK\\Bin\\x64\\Medialooks.MFormats.x64.dll";
const ML_PLUGIN_DLL =
  "C:\\Program Files (x86)\\Medialooks\\MFormats SDK\\Bin\\x64\\BlueFish\\Medialooks.Device.BF.x64.dll";
const BLUEFISH_TOOLBOX = "C:\\Program Files\\Bluefish444\\Utilities\\BlueToolbox.exe";

let injectoCache = { at: 0, value: null, inFlight: null };

function pushError(errors, code, detail) {
  errors.push({ code, detail: detail != null ? String(detail) : null });
}

function fileVersionField(filePath, field, errors, code) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return fileVersionInfo(filePath, field);
  } catch (e) {
    pushError(errors, code, e && e.message ? e.message : e);
    return null;
  }
}

async function readInjectoRegistry(errors) {
  const result = {
    use_bf_fifo: null,
    enable_ai_keying: null,
    preset: null,
    preset_type: null,
  };
  let sid = null;
  try {
    const sids = await listInteractiveHkuSids();
    for (const candidate of sids) {
      const parsed = await queryRegistry(`HKU\\${candidate}\\Software\\Injecto`);
      if (
        parsed.UseBFFifo == null &&
        parsed.EnableAIKeying == null &&
        parsed.Preset == null &&
        parsed.PresetType == null
      ) {
        continue;
      }
      sid = candidate;
      if (parsed.UseBFFifo != null) result.use_bf_fifo = Number(parsed.UseBFFifo);
      if (parsed.EnableAIKeying != null) result.enable_ai_keying = Number(parsed.EnableAIKeying);
      if (parsed.Preset != null) result.preset = String(parsed.Preset);
      if (parsed.PresetType != null) result.preset_type = String(parsed.PresetType);
      break;
    }
  } catch (e) {
    pushError(errors, "injecto_registry", e && e.message ? e.message : e);
  }
  return { result, sid };
}

function bluefishModeFromFifo(useBfFifo) {
  if (useBfFifo === 1) return "FIFO";
  if (useBfFifo === 0) return "FRAME_STORE";
  return "unknown";
}

function getInjectoVersion(errors) {
  for (const candidate of INJECTO_CLIENT_CANDIDATES) {
    const ver = fileVersionField(candidate, "ProductVersion", errors, "injecto_version");
    if (ver) return { version: ver, path: candidate };
  }
  return { version: null, path: null };
}

async function collectInjectoHostFactsUncached() {
  const errors = [];
  const collectedAt = new Date().toISOString();

  const nvidia = await collectNvidiaGpus(errors);
  const injecto = getInjectoVersion(errors);
  const medialookVersion = fileVersionField(ML_VERSION_DLL, "FileVersion", errors, "medialook_version");
  const medialookPlugin = fileVersionField(ML_PLUGIN_DLL, "ProductVersion", errors, "medialook_plugin");
  const bluefishVersion = fileVersionField(BLUEFISH_TOOLBOX, "FileVersion", errors, "bluefish_version");

  const { result: reg, sid } = await readInjectoRegistry(errors);

  const looksLikeInjecto =
    Boolean(injecto.version) ||
    Boolean(medialookVersion) ||
    Boolean(medialookPlugin) ||
    Boolean(bluefishVersion) ||
    (Array.isArray(nvidia) && nvidia.length > 0) ||
    reg.use_bf_fifo != null;

  if (!looksLikeInjecto && errors.length === 0) {
    return {
      present: false,
      descriptive_name: null,
      injecto_version: null,
      injecto_client_path: null,
      medialook_version: null,
      medialook_plugin: null,
      bluefish_mode: "unknown",
      bluefish_version: null,
      nvidia_gpus: [],
      registry: reg,
      console_user_sid: sid,
      collected_at: collectedAt,
      errors: [],
    };
  }

  return {
    present: looksLikeInjecto,
    descriptive_name: null,
    injecto_version: injecto.version,
    injecto_client_path: injecto.path,
    medialook_version: medialookVersion,
    medialook_plugin: medialookPlugin,
    bluefish_mode: bluefishModeFromFifo(reg.use_bf_fifo),
    bluefish_version: bluefishVersion,
    nvidia_gpus: nvidia,
    registry: reg,
    console_user_sid: sid,
    collected_at: collectedAt,
    errors,
  };
}

/**
 * @returns {Promise<object|null>} injecto facts or null when not Windows
 */
async function collectInjectoHostFacts() {
  if (process.platform !== "win32") return null;

  const minIntervalMs = probeMinIntervalMs();
  const now = Date.now();
  if (injectoCache.inFlight) return injectoCache.inFlight;
  if (injectoCache.value && now - injectoCache.at < minIntervalMs) return injectoCache.value;

  const run = (async () => {
    try {
      const value = await collectInjectoHostFactsUncached();
      injectoCache = { at: Date.now(), value, inFlight: null };
      // eslint-disable-next-line no-console
      console.log(
        `[win32] injecto-facts refreshed present=${value && value.present} errors=${(value && value.errors && value.errors.length) || 0}`,
      );
      return value;
    } catch (err) {
      if (injectoCache.value) {
        injectoCache = { at: Date.now(), value: injectoCache.value, inFlight: null };
        return injectoCache.value;
      }
      injectoCache = { at: 0, value: null, inFlight: null };
      throw err;
    }
  })();
  injectoCache = { ...injectoCache, inFlight: run };
  return run;
}

function clearInjectoFactsCache() {
  injectoCache = { at: 0, value: null, inFlight: null };
}

module.exports = {
  collectInjectoHostFacts,
  clearInjectoFactsCache,
  INJECTO_CLIENT_CANDIDATES,
  ML_VERSION_DLL,
  ML_PLUGIN_DLL,
  BLUEFISH_TOOLBOX,
};
