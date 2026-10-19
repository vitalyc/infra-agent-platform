/** Shipped Hosts view presets (read-only in UI). */

const HOSTS_SEED_PRESETS = {
  all: {
    id: "all",
    title: "All Hosts",
    ownerUserId: "system",
    pageType: "hosts",
    filters: {},
    columns: ["status", "hostName", "os", "cpu", "mem", "disk", "sleep", "services", "alerts", "lastSeen", "agentVer"],
    sorting: [{ id: "hostName", desc: false }],
    expandedRow: { defaultTab: "services" },
    readOnly: true,
  },
};

const HOSTS_COLUMN_IDS = [
  "status",
  "hostName",
  "os",
  "cpu",
  "mem",
  "disk",
  "sleep",
  "gpu",
  "services",
  "alerts",
  "lastSeen",
  "agentVer",
  "publicIp",
  "internalIp",
  "platform",
  "agentStatus",
  "environment",
  "product",
  "products",
  "environments",
  "liveCount",
  "missingCount",
  "deadCount",
  "metricsAt",
  "hostTags",
  "tagName",
  "injectoVer",
  "mediaLook",
  "mlPlugin",
  "blfishMode",
  "blfishDriver",
  "nvidiaCount",
];

function slugifyViewTitle(title) {
  const base = String(title || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "");
  return base || "view";
}

function normalizeHostsViewPayload(payload, ownerUserId, existing) {
  const prev = existing && typeof existing === "object" ? existing : {};
  const body = payload && typeof payload === "object" ? payload : {};
  const title = String(body.title != null ? body.title : prev.title || "").trim();
  if (!title) throw new Error("view_title_required");

  const filtersRaw = body.filters && typeof body.filters === "object" ? body.filters : prev.filters || {};
  const filters = { ...filtersRaw };
  if (Array.isArray(filters.hostTypes)) {
    filters.hostTypes = filters.hostTypes
      .map((v) => String(v).trim().toLowerCase())
      .filter((v) => v === "injecto" || v === "general");
  }
  const columnsRaw = Array.isArray(body.columns) ? body.columns : prev.columns || HOSTS_SEED_PRESETS.all.columns;
  const columns = columnsRaw.map((c) => String(c)).filter((c) => HOSTS_COLUMN_IDS.includes(c));
  if (!columns.length) throw new Error("view_columns_required");

  const sorting = Array.isArray(body.sorting) ? body.sorting : prev.sorting || [];
  const expandedRow =
    body.expandedRow && typeof body.expandedRow === "object"
      ? body.expandedRow
      : prev.expandedRow || { defaultTab: "services" };

  const now = new Date().toISOString();
  return {
    id: String(body.id || prev.id || slugifyViewTitle(title)),
    title,
    ownerUserId: String(ownerUserId || prev.ownerUserId || ""),
    pageType: "hosts",
    filters,
    columns,
    sorting,
    expandedRow,
    createdAt: prev.createdAt || now,
    updatedAt: now,
    readOnly: false,
  };
}

const SERVICES_SEED_PRESETS = {
  all: {
    id: "all",
    title: "All Services",
    ownerUserId: "system",
    pageType: "services",
    filters: {},
    columns: [
      "status",
      "service",
      "host",
      "source",
      "pid",
      "app_version",
      "environment",
      "product",
      "role",
      "uptime",
      "cpu",
      "mem",
      "logs",
      "links",
      "actions",
    ],
    sorting: [{ id: "service", desc: false }],
    readOnly: true,
  },
};

const SERVICES_COLUMN_IDS = [
  "status",
  "service",
  "host",
  "source",
  "pid",
  "app_version",
  "environment",
  "product",
  "role",
  "uptime",
  "cpu",
  "mem",
  "httpRpm",
  "httpP95",
  "heapPct",
  "heapMb",
  "loopP95",
  "logs",
  "links",
  "install",
  "actions",
  "instanceKey",
  "client",
  "displayHostname",
  "hostEnvironment",
  "hostProduct",
  "heartbeat",
  "missingSince",
  "lastStarted",
  "configRoots",
  "configFiles",
  "logTargets",
  "health",
  "counters",
  "safeConfig",
  "serviceTags",
  "tagName",
];

function seedPresetsForPageType(pageType) {
  return String(pageType || "") === "services" ? SERVICES_SEED_PRESETS : HOSTS_SEED_PRESETS;
}

function isReadOnlySeed(pageType, viewId) {
  return Boolean(seedPresetsForPageType(pageType)[String(viewId || "")]);
}

function findSavedView(views, ownerUserId, viewId, pageType) {
  const uid = String(ownerUserId || "");
  const id = String(viewId || "");
  const pt = pageType != null && pageType !== "" ? String(pageType) : null;
  return (
    views.find((v) => {
      if (!v || v.id !== id || v.ownerUserId !== uid) return false;
      if (pt != null && v.pageType !== pt) return false;
      return true;
    }) || null
  );
}

function findSavedViewIndex(views, ownerUserId, viewId, pageType) {
  const uid = String(ownerUserId || "");
  const id = String(viewId || "");
  const pt = pageType != null && pageType !== "" ? String(pageType) : null;
  return views.findIndex((v) => {
    if (!v || v.id !== id || v.ownerUserId !== uid) return false;
    if (pt != null && v.pageType !== pt) return false;
    return true;
  });
}

function normalizeServicesViewPayload(payload, ownerUserId, existing) {
  const prev = existing && typeof existing === "object" ? existing : {};
  const body = payload && typeof payload === "object" ? payload : {};
  const title = String(body.title != null ? body.title : prev.title || "").trim();
  if (!title) throw new Error("view_title_required");

  const filters = body.filters && typeof body.filters === "object" ? body.filters : prev.filters || {};
  const columnsRaw = Array.isArray(body.columns) ? body.columns : prev.columns || SERVICES_SEED_PRESETS.all.columns;
  const columns = columnsRaw.map((c) => String(c)).filter((c) => SERVICES_COLUMN_IDS.includes(c));
  if (!columns.length) throw new Error("view_columns_required");

  const sorting = Array.isArray(body.sorting) ? body.sorting : prev.sorting || [];

  const now = new Date().toISOString();
  return {
    id: String(body.id || prev.id || slugifyViewTitle(title)),
    title,
    ownerUserId: String(ownerUserId || prev.ownerUserId || ""),
    pageType: "services",
    filters,
    columns,
    sorting,
    createdAt: prev.createdAt || now,
    updatedAt: now,
    readOnly: false,
  };
}

module.exports = {
  HOSTS_SEED_PRESETS,
  HOSTS_COLUMN_IDS,
  SERVICES_SEED_PRESETS,
  SERVICES_COLUMN_IDS,
  slugifyViewTitle,
  seedPresetsForPageType,
  isReadOnlySeed,
  findSavedView,
  findSavedViewIndex,
  normalizeHostsViewPayload,
  normalizeServicesViewPayload,
};
