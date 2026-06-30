function normalizeLogTargetEntry(target) {
  if (!target) return null;
  if (typeof target === "string") {
    const value = String(target).trim();
    return value ? { kind: "file_glob", value } : null;
  }
  if (typeof target === "object") {
    const kind = String(target.kind || "file_glob").trim();
    const value = String(target.value || "").trim();
    if (!value) return null;
    return { kind, value };
  }
  return null;
}

function mergeLogTargets(...lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const norm = normalizeLogTargetEntry(item);
      if (!norm) continue;
      const key = `${norm.kind}::${norm.value.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(norm);
    }
  }
  return out;
}

function pm2LogTargets(proc) {
  if (!proc) return [];
  const out = [];
  if (proc.out_log) out.push({ kind: "file_glob", value: proc.out_log });
  if (proc.err_log && proc.err_log !== proc.out_log) {
    out.push({ kind: "file_glob", value: proc.err_log });
  }
  return out;
}

function applyServiceOverlay(meta, overlay) {
  const base = meta && typeof meta === "object" ? meta : {};
  const tags = { ...(base.tags && typeof base.tags === "object" ? base.tags : {}) };
  const group = { ...(base.group && typeof base.group === "object" ? base.group : {}) };

  if (overlay) {
    if (overlay.environment) tags.environment = overlay.environment;
    if (overlay.product) {
      tags.product = overlay.product;
      group.product = overlay.product;
    }
    if (overlay.client) group.client = overlay.client;
  }

  const log_targets = mergeLogTargets(
    base.log_targets,
    overlay && overlay.log_targets,
    base._pm2_log_targets,
  );

  const links = overlay
    ? (Array.isArray(overlay.links) ? overlay.links : [])
    : (Array.isArray(base.links) ? base.links : undefined);

  const out = {
    ...base,
    tags,
    group: Object.keys(group).length ? group : base.group,
    log_targets,
  };
  if (links) out.links = links;
  delete out._pm2_log_targets;
  return out;
}

module.exports = {
  mergeLogTargets,
  pm2LogTargets,
  applyServiceOverlay,
  normalizeLogTargetEntry,
};
