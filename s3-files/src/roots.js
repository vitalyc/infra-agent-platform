const { normalizePrefix } = require("./keys");

const ROOT_SPECS = [
  {
    id: "infra-agent",
    label: "Agent installer",
    bucketKey: "INFRA_AGENT_INSTALLER_S3_BUCKET",
    prefixKey: "INFRA_AGENT_INSTALLER_S3_PREFIX",
    regionKey: "INFRA_AGENT_INSTALLER_S3_REGION",
    defaultBucket: "infra-agent-platform-packages",
    defaultPrefix: "infra-agent",
  },
  {
    id: "commands",
    label: "Install packages",
    bucketKey: "CONTROL_PLANE_COMMANDS_S3_BUCKET",
    prefixKey: "CONTROL_PLANE_COMMANDS_S3_PREFIX",
    regionKey: "CONTROL_PLANE_COMMANDS_S3_REGION",
    defaultPrefix: "commands",
  },
  {
    id: "installator",
    label: "installator",
    bucketKey: "CONTROL_PLANE_INSTALLATOR_DATA_S3_BUCKET",
    prefixKey: "CONTROL_PLANE_INSTALLATOR_DATA_S3_PREFIX",
    regionKey: "CONTROL_PLANE_INSTALLATOR_DATA_S3_REGION",
    defaultBucket: "installator-data",
    defaultPrefix: "versions",
  },
  {
    id: "models",
    label: "Models",
    bucketKey: "CONTROL_PLANE_MODELS_S3_BUCKET",
    prefixKey: "CONTROL_PLANE_MODELS_S3_PREFIX",
    regionKey: "CONTROL_PLANE_MODELS_S3_REGION",
    defaultBucket: "tgi-prod-models",
    defaultPrefix: "models",
  },
  {
    id: "logs",
    label: "Logs",
    bucketKey: "CONTROL_PLANE_LOGS_S3_BUCKET",
    prefixKey: "CONTROL_PLANE_LOGS_S3_PREFIX",
    regionKey: "CONTROL_PLANE_LOGS_S3_REGION",
    defaultPrefix: "infra-agent-logs",
  },
];

function isSafeRootId(id) {
  return /^[a-z][a-z0-9_-]{0,31}$/.test(String(id || ""));
}

function describeUri(bucket, prefix) {
  return prefix ? `s3://${bucket}/${prefix}` : `s3://${bucket}`;
}

function pick(config, key, fallback = "") {
  const v = config && config[key];
  if (v == null) return fallback;
  const s = String(v).trim();
  return s || fallback;
}

function resolveRoots(config) {
  const defaultRegion = pick(config, "AWS_REGION", "us-east-1") || "us-east-1";
  const roots = [];
  const seen = new Set();

  function add(id, label, bucket, prefix, region) {
    const b = String(bucket || "").trim();
    if (!b || !isSafeRootId(id)) return;
    const p = normalizePrefix(prefix);
    const r = String(region || defaultRegion).trim() || defaultRegion;
    const key = `${b}|${p}|${r}`;
    if (seen.has(key)) return;
    seen.add(key);
    roots.push({
      id,
      label,
      bucket: b,
      prefix: p,
      region: r,
      s3_uri: describeUri(b, p),
    });
  }

  for (const spec of ROOT_SPECS) {
    const bucket = pick(config, spec.bucketKey, spec.defaultBucket || "");
    add(
      spec.id,
      spec.label,
      bucket,
      pick(config, spec.prefixKey, spec.defaultPrefix || ""),
      pick(config, spec.regionKey, "") || pick(config, "S3_FILES_REGION", "") || defaultRegion,
    );
  }

  const extraBucket = pick(config, "S3_FILES_BUCKET", "");
  if (extraBucket) {
    add(
      "custom",
      "Custom",
      extraBucket,
      pick(config, "S3_FILES_PREFIX", ""),
      pick(config, "S3_FILES_REGION", "") || defaultRegion,
    );
  }

  return roots;
}

const PREFERRED_DEFAULT_ROOT = "infra-agent";

function pickDefaultRootId(roots) {
  if (!Array.isArray(roots) || !roots.length) return "";
  if (roots.some((r) => r.id === PREFERRED_DEFAULT_ROOT)) return PREFERRED_DEFAULT_ROOT;
  return roots[0].id;
}

module.exports = { ROOT_SPECS, PREFERRED_DEFAULT_ROOT, isSafeRootId, resolveRoots, pickDefaultRootId };
