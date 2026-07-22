/**
 * Collect Injecto host configuration (GPU, Bluefish, MediaLook, Injecto version).
 * Windows-only; returns null on non-Windows so callers can omit the field.
 */
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);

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

function pushError(errors, code, detail) {
  errors.push({ code, detail: detail != null ? String(detail) : null });
}

async function runPowerShell(script, timeoutMs = 15000) {
  const { stdout } = await execFileAsync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
    { windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
  );
  return String(stdout || "").trim();
}

async function fileVersionInfo(filePath, field) {
  if (!fs.existsSync(filePath)) return null;
  const escaped = String(filePath).replace(/'/g, "''");
  const prop = field === "ProductVersion" ? "ProductVersion" : "FileVersion";
  const script = `(Get-Item -LiteralPath '${escaped}').VersionInfo.${prop}`;
  try {
    const out = await runPowerShell(script);
    return out || null;
  } catch (_) {
    return null;
  }
}

async function collectNvidiaGpus(errors) {
  const script = `
$ErrorActionPreference = 'Stop'
Get-CimInstance Win32_PnPSignedDriver |
  Where-Object { $_.DeviceClass -eq 'DISPLAY' -and $_.Manufacturer -match 'NVIDIA' } |
  ForEach-Object { "$($_.DeviceName) $($_.DriverVersion)" } |
  ConvertTo-Json -Compress
`.trim();
  try {
    const out = await runPowerShell(script, 20000);
    if (!out) return [];
    const parsed = JSON.parse(out);
    if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
    if (typeof parsed === "string" && parsed.trim()) return [parsed.trim()];
    return [];
  } catch (e) {
    pushError(errors, "nvidia_wmi", e && e.message ? e.message : e);
    return [];
  }
}

async function resolveConsoleUserSid(errors) {
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
$explorer = Get-CimInstance Win32_Process -Filter "Name = 'explorer.exe'" | Select-Object -First 1
if (-not $explorer) { '' ; exit 0 }
$owner = Invoke-CimMethod -InputObject $explorer -MethodName GetOwner
if (-not $owner -or -not $owner.User) { '' ; exit 0 }
$nt = New-Object System.Security.Principal.NTAccount($owner.Domain, $owner.User)
$nt.Translate([System.Security.Principal.SecurityIdentifier]).Value
`.trim();
  try {
    const sid = await runPowerShell(script, 12000);
    return sid || null;
  } catch (e) {
    pushError(errors, "console_user_sid", e && e.message ? e.message : e);
    return null;
  }
}

async function readInjectoRegistry(sid, errors) {
  const result = {
    use_bf_fifo: null,
    enable_ai_keying: null,
    preset: null,
    preset_type: null,
  };
  if (!sid) return result;
  const escapedSid = String(sid).replace(/'/g, "''");
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
$path = "Registry::HKEY_USERS\\${escapedSid}\\Software\\Injecto"
if (-not (Test-Path -LiteralPath $path)) { '{}' ; exit 0 }
$k = Get-Item -LiteralPath $path
$out = @{}
foreach ($name in @('UseBFFifo','EnableAIKeying','Preset','PresetType')) {
  try { $out[$name] = $k.GetValue($name) } catch {}
}
$out | ConvertTo-Json -Compress
`.trim();
  try {
    const out = await runPowerShell(script);
    if (!out) return result;
    const parsed = JSON.parse(out);
    if (parsed && typeof parsed === "object") {
      if (parsed.UseBFFifo != null) result.use_bf_fifo = Number(parsed.UseBFFifo);
      if (parsed.EnableAIKeying != null) result.enable_ai_keying = Number(parsed.EnableAIKeying);
      if (parsed.Preset != null) result.preset = String(parsed.Preset);
      if (parsed.PresetType != null) result.preset_type = String(parsed.PresetType);
    }
  } catch (e) {
    pushError(errors, "injecto_registry", e && e.message ? e.message : e);
  }
  return result;
}

function bluefishModeFromFifo(useBfFifo) {
  if (useBfFifo === 1) return "FIFO";
  if (useBfFifo === 0) return "FRAME_STORE";
  return "unknown";
}

async function getInjectoVersion(errors) {
  for (const candidate of INJECTO_CLIENT_CANDIDATES) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const ver = await fileVersionInfo(candidate, "ProductVersion");
      if (ver) return { version: ver, path: candidate };
    } catch (e) {
      pushError(errors, "injecto_version", e && e.message ? e.message : e);
    }
  }
  return { version: null, path: null };
}

/**
 * @returns {Promise<object|null>} injecto facts or null when not Windows
 */
async function collectInjectoHostFacts() {
  if (process.platform !== "win32") return null;

  const errors = [];
  const collectedAt = new Date().toISOString();

  const [nvidia, sid, injecto, medialookVersion, medialookPlugin, bluefishVersion] = await Promise.all([
    collectNvidiaGpus(errors),
    resolveConsoleUserSid(errors),
    getInjectoVersion(errors),
    fileVersionInfo(ML_VERSION_DLL, "FileVersion").catch((e) => {
      pushError(errors, "medialook_version", e && e.message ? e.message : e);
      return null;
    }),
    fileVersionInfo(ML_PLUGIN_DLL, "ProductVersion").catch((e) => {
      pushError(errors, "medialook_plugin", e && e.message ? e.message : e);
      return null;
    }),
    fileVersionInfo(BLUEFISH_TOOLBOX, "FileVersion").catch((e) => {
      pushError(errors, "bluefish_version", e && e.message ? e.message : e);
      return null;
    }),
  ]);

  const reg = await readInjectoRegistry(sid, errors);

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

module.exports = {
  collectInjectoHostFacts,
  INJECTO_CLIENT_CANDIDATES,
  ML_VERSION_DLL,
  ML_PLUGIN_DLL,
  BLUEFISH_TOOLBOX,
};
