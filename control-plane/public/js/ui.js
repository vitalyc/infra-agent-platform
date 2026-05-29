const logoutBtn = document.getElementById("logoutBtn");
const userInfo = document.getElementById("userInfo");
const accountSummary = document.getElementById("accountSummary");
const accountName = document.getElementById("accountName");
const accountAvatar = document.getElementById("accountAvatar");
const status = document.getElementById("status");
const tabButtons = Array.from(document.querySelectorAll(".tab-btn"));
const views = Array.from(document.querySelectorAll(".view"));
const envFilters = document.getElementById("envFilters");
const envAllBtn = document.getElementById("envAllBtn");
const envFilterKey = "control-plane-env-filter";
const productFilters = document.getElementById("productFilters");
const productAllBtn = document.getElementById("productAllBtn");
const productFilterKey = "control-plane-product-filter";

let hostsTable = null;
let servicesTable = null;
let envTable = null;
let selectedEnvironments = new Set(JSON.parse(localStorage.getItem(envFilterKey) || "[]"));
let selectedProducts = new Set(JSON.parse(localStorage.getItem(productFilterKey) || "[]"));
let lastEnvFilterSig = "";
let lastProductFilterSig = "";
let lastUiSnapshot = "";
let loadInFlight = null;
let editModal = null;
let editHost = "";
let editServiceType = "";
let editInstanceKey = "";
let configModal = null;
let runSmokeModal = null;
let runSmokeHost = "";
let runSmokeHostPlatform = "";
/** Rows for #packageJobCommandSelect: { package_key, command_ref, entry_relative_path, sha256, size_bytes, disruptive } */
let packageJobSelectOptions = [];

let hostActivityModal = null;
let hostActivityAgentId = "";
let hostLogTextAutoTimer = null;
let hostLogTextLabelTimer = null;
let hostLogTextAutoStartedAt = 0;
const HOST_LOG_TEXT_AUTO_MS = 15000;

let hostJobRunAutoTimer = null;
let hostJobRunsCache = [];
let hostJobRunSelectedId = "";
const JOB_RUNNER_AUTO_MS = 2500;
const JOB_TERMINAL = new Set(["succeeded", "failed", "user_rejected", "cancelled", "deferred"]);

const editProductInput = document.getElementById("editProduct");
const editClientInput = document.getElementById("editClient");
const linksTableBody = document.getElementById("linksTableBody");
const addLinkRowBtn = document.getElementById("addLinkRowBtn");
const saveServiceMetaBtn = document.getElementById("saveServiceMetaBtn");
const cfgInstallRoot = document.getElementById("cfgInstallRoot");
const cfgConfigRoots = document.getElementById("cfgConfigRoots");
const cfgConfigFiles = document.getElementById("cfgConfigFiles");
const cfgLogTargets = document.getElementById("cfgLogTargets");
const cfgSafeConfig = document.getElementById("cfgSafeConfig");

function setStatus(text, cls) {
  status.textContent = text;
  status.className = "small " + (cls || "muted");
}

function looksLikeUuid(v) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(v || ""));
}

function getInitials(name) {
  const s = String(name || "").trim();
  if (!s) return "U";
  if (s.includes("@")) return s[0].toUpperCase();
  const parts = s.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function setUserInfo(user) {
  if (!userInfo) return;
  if (!user) {
    userInfo.textContent = "";
    if (accountName) accountName.textContent = "Account";
    if (accountAvatar) accountAvatar.textContent = "A";
    return;
  }
  const rawUsername = user.username || "";
  const email = user.email || "";
  const displayName = user.display_name || (email && looksLikeUuid(rawUsername) ? email : (rawUsername || email || "unknown"));
  const groups = Array.isArray(user.groups) ? user.groups.join(", ") : "";
  userInfo.textContent = groups ? `Signed in as ${displayName} (${groups})` : `Signed in as ${displayName}`;
  if (accountName) accountName.textContent = displayName;
  if (accountAvatar) accountAvatar.textContent = getInitials(displayName);
}

function esc(v) {
  return String(v == null ? "" : v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function badge(v) {
  const raw = String(v || "").trim().toLowerCase();
  let cls = "unknown";
  let label = raw || "unknown";
  if (raw === "ok" || raw === "live") {
    cls = "live";
    label = raw || "live";
  } else if (raw === "missing" || raw === "degraded" || raw === "warning") {
    cls = "missing";
  } else if (raw === "dead" || raw === "error" || raw === "down") {
    cls = "dead";
  }
  return "<span class='badge " + esc(cls) + "'>" + esc(label) + "</span>";
}

/** commands_platform (AL2023 / win) + os_family from agent host_facts */
function formatHostOs(h) {
  const platform = String((h && h.commands_platform) || "").trim();
  const osFamily = String((h && h.os_family) || "").trim();
  if (!platform && !osFamily) {
    return "<span class='small muted' title='Agent has not reported host_facts yet'>—</span>";
  }
  let html = "";
  if (platform) {
    html += "<span class='badge live' title='commands_platform'>" + esc(platform) + "</span>";
  }
  if (osFamily) {
    html += " <span class='small muted' title='os_family'>" + esc(osFamily) + "</span>";
  }
  return html;
}

function formatTags(tags) {
  if (!tags || typeof tags !== "object") return "-";
  const entries = Object.entries(tags);
  return entries.length ? entries.map(([k, v]) => esc(k + "=" + v)).join(", ") : "-";
}

function formatLinks(links) {
  if (!Array.isArray(links) || !links.length) return "-";
  return links
    .map(
      (lnk) =>
        "<a href='" +
        esc(lnk.url || "#") +
        "' target='_blank' rel='noopener noreferrer'>" +
        esc(lnk.label || lnk.url || "link") +
        "</a>",
    )
    .join(", ");
}

function toSafeLinksArray(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((lnk) => ({
      label: lnk && lnk.label != null ? String(lnk.label) : "",
      url: lnk && lnk.url != null ? String(lnk.url) : "",
    }))
    .filter((lnk) => lnk.label || lnk.url);
}

function prettyOrDash(v) {
  if (v == null || v === "") return "-";
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

function resolveEnv(serviceRow, hostTags) {
  const svcEnv = serviceRow && serviceRow.tags && serviceRow.tags.environment ? String(serviceRow.tags.environment) : "";
  const hostEnv = hostTags && hostTags.environment ? String(hostTags.environment) : "";
  return svcEnv || hostEnv || "unassigned";
}

function envAllowed(env) {
  if (selectedEnvironments.size === 0) return true;
  return selectedEnvironments.has(String(env || "unassigned"));
}

function resolveProduct(serviceRow, hostTags) {
  const svcProduct = serviceRow && serviceRow.tags && serviceRow.tags.product ? String(serviceRow.tags.product) : "";
  const hostProduct = hostTags && hostTags.product ? String(hostTags.product) : "";
  return svcProduct || hostProduct || "unassigned";
}

function productAllowed(product) {
  if (selectedProducts.size === 0) return true;
  return selectedProducts.has(String(product || "unassigned"));
}

function persistEnvFilter() {
  localStorage.setItem(envFilterKey, JSON.stringify(Array.from(selectedEnvironments)));
}

function persistProductFilter() {
  localStorage.setItem(productFilterKey, JSON.stringify(Array.from(selectedProducts)));
}

function syncEnvFilterUi() {
  const showAll = selectedEnvironments.size === 0;
  envAllBtn.classList.toggle("active", showAll);
  Array.from(document.querySelectorAll(".env-filter-btn")).forEach((btn) => {
    const v = btn.getAttribute("data-env") || "";
    btn.classList.toggle("active", !showAll && selectedEnvironments.has(v));
  });
}

function syncProductFilterUi() {
  const showAll = selectedProducts.size === 0;
  productAllBtn.classList.toggle("active", showAll);
  Array.from(document.querySelectorAll(".product-filter-btn")).forEach((btn) => {
    const v = btn.getAttribute("data-product") || "";
    btn.classList.toggle("active", !showAll && selectedProducts.has(v));
  });
}

function onEnvChipClick(envVal, event) {
  const v = envVal || "";
  if (!v) return;
  const multiSelect = Boolean(event && (event.ctrlKey || event.metaKey));
  if (multiSelect) {
    if (selectedEnvironments.has(v)) selectedEnvironments.delete(v);
    else selectedEnvironments.add(v);
  } else {
    selectedEnvironments = new Set([v]);
  }
  persistEnvFilter();
  syncEnvFilterUi();
  lastUiSnapshot = "";
  load({ silent: true });
}

function onProductChipClick(productVal, event) {
  const v = productVal || "";
  if (!v) return;
  const multiSelect = Boolean(event && (event.ctrlKey || event.metaKey));
  if (multiSelect) {
    if (selectedProducts.has(v)) selectedProducts.delete(v);
    else selectedProducts.add(v);
  } else {
    selectedProducts = new Set([v]);
  }
  persistProductFilter();
  syncProductFilterUi();
  lastUiSnapshot = "";
  load({ silent: true });
}

function bindEnvFilterButtons() {
  envFilters.querySelectorAll(".env-filter-btn").forEach((btn) => {
    btn.addEventListener("click", (event) => onEnvChipClick(btn.getAttribute("data-env") || "", event));
  });
}

function bindProductFilterButtons() {
  productFilters.querySelectorAll(".product-filter-btn").forEach((btn) => {
    btn.addEventListener("click", (event) => onProductChipClick(btn.getAttribute("data-product") || "", event));
  });
}

function buildEnvFilterOptions(envRows) {
  const envSet = new Set((envRows || []).map((r) => String(r.environment || "unassigned")));
  const sig = Array.from(envSet).sort().join("\n");
  const current = new Set(selectedEnvironments);
  const pruned = new Set();
  for (const v of current) {
    if (envSet.has(v)) pruned.add(v);
  }
  selectedEnvironments = pruned;
  if (selectedEnvironments.size === 0) persistEnvFilter();
  syncEnvFilterUi();
  if (sig === lastEnvFilterSig) return;
  lastEnvFilterSig = sig;
  envFilters.innerHTML = Array.from(envSet)
    .sort()
    .map((env) => "<button type='button' class='env-toggle env-filter-btn' data-env='" + esc(env) + "'>" + esc(env) + "</button>")
    .join("");
  syncEnvFilterUi();
  bindEnvFilterButtons();
}

function buildProductFilterOptions(serviceRows) {
  const productSet = new Set((serviceRows || []).map((r) => resolveProduct(r, r.host_tags || {})));
  const sig = Array.from(productSet).sort().join("\n");
  const current = new Set(selectedProducts);
  const pruned = new Set();
  for (const v of current) {
    if (productSet.has(v)) pruned.add(v);
  }
  selectedProducts = pruned;
  if (selectedProducts.size === 0) persistProductFilter();
  syncProductFilterUi();
  if (sig === lastProductFilterSig) return;
  lastProductFilterSig = sig;
  productFilters.innerHTML = Array.from(productSet)
    .sort()
    .map((product) => "<button type='button' class='env-toggle product-filter-btn' data-product='" + esc(product) + "'>" + esc(product) + "</button>")
    .join("");
  syncProductFilterUi();
  bindProductFilterButtons();
}

function upsertHostsTable(hosts) {
  const rows = (hosts || [])
    .filter((h) => {
      const services = Array.isArray(h.services) ? h.services : [];
      // If agent is alive but it currently reports 0 services (e.g. all are dead),
      // we still want to show the host status/log-upload status.
      if (!services.length) return true;
      return services.some((s) => envAllowed(resolveEnv(s, h.tags || {})) && productAllowed(resolveProduct(s, h.tags || {})));
    })
    .map((h) => {
      const servicesHtml = (h.services || [])
        .map(
          (s) =>
            "<div>" +
            esc(s.service_type) +
            "(" +
            esc(s.instance_key) +
            ") pid=" +
            esc(s.pid == null ? "-" : s.pid) +
            " " +
            badge(s.status) +
            " <span class='small'>hb: " +
            esc(s.last_seen_at || "-") +
            " tags: " +
            formatTags(s.tags) +
            "</span></div>",
        )
        .join("");
      const counters = h.status_counters || {};
      const active = (counters.live || 0) + (counters.missing || 0);
      const total = h.service_count || 0;
      const lu = h.log_upload_status || {};
      const luRun = lu.last_run || {};
      const luMode = lu.mode || "-";
      const luTime = luRun.at || "-";
      const luUploaded = luRun.uploaded == null ? "-" : String(luRun.uploaded);
      const luSkipped = luRun.skipped == null ? "-" : String(luRun.skipped);
      const luErrors = luRun.errors && Array.isArray(luRun.errors) ? String(luRun.errors.length) : "0";
      const luErrorMsg = lu.last_error ? String(lu.last_error) : "";
      const logUpload =
        "mode=" +
        esc(luMode) +
        " | uploaded=" +
        esc(luUploaded) +
        " | skipped=" +
        esc(luSkipped) +
        " | errors=" +
        esc(luErrors) +
        " <span class='small'>at: " +
        esc(luTime) +
        (luErrorMsg ? " | last_error: " + esc(luErrorMsg) : "") +
        "</span>" +
        " <button type='button' class='btn btn-xs btn-sm btn-outline-secondary open-host-activity-modal' data-host='" +
        esc(h.agent_id || "") +
        "'>Details</button>";
      return {
        host: h.agent_id || "-",
        agent_status: badge(h.agent_status || "unknown"),
        os: formatHostOs(h),
        tags: formatTags(h.tags),
        services: servicesHtml || "-",
        status: "live: " + (counters.live || 0) + ", missing: " + (counters.missing || 0) + ", dead: " + (counters.dead || 0),
        count: active + "/" + total,
        log_upload: logUpload,
        last_seen: h.last_seen_at || "-",
        commands:
          "<button type='button' class='btn btn-xs btn-sm btn-outline-primary queue-smoke-package-job' data-host='" +
          esc(h.agent_id || "") +
          "' data-commands-platform='" +
          esc(h.commands_platform || "") +
          "' data-os-family='" +
          esc(h.os_family || "") +
          "' title='Queue a command package for this host OS'>Package job</button>",
        delete:
          "<button type='button' class='btn btn-xs btn-sm btn-outline-danger delete-host' data-host='" +
          esc(h.agent_id || "") +
          "'>Invalidate</button>",
      };
    });

  if (!hostsTable) {
    hostsTable = $("#hostsTable").DataTable({
      data: rows,
      columns: [
        { data: "host" },
        { data: "agent_status" },
        { data: "os" },
        { data: "tags" },
        { data: "services" },
        { data: "status" },
        { data: "count" },
        { data: "log_upload" },
        { data: "last_seen" },
        { data: "commands" },
        { data: "delete" },
      ],
      order: [[0, "asc"]],
      pageLength: 25,
      deferRender: true,
    });
  } else {
    hostsTable.clear();
    hostsTable.rows.add(rows);
    hostsTable.draw(false);
  }
}

function upsertServicesTable(services) {
  const rows = (services || [])
    .filter((s) => envAllowed(resolveEnv(s, s.host_tags || {})) && productAllowed(resolveProduct(s, s.host_tags || {})))
    .map((s) => ({
      service: (s.service || "unknown") + "(" + (s.instance_key || "?") + ")",
      host: s.host || "-",
      pid: s.pid == null ? "-" : String(s.pid),
      tags: formatTags(s.tags),
      groups: "product=" + ((s.group && s.group.product) || "-") + ", client=" + ((s.group && s.group.client) || "-"),
      links: formatLinks(s.links),
      status: badge(s.status || "unknown"),
      heartbeat: s.heartbeat || "-",
      logs:
        "<button type='button' class='btn btn-xs btn-sm btn-outline-dark open-log-viewer' data-host='" +
        esc(s.host || "") +
        "' data-service='" +
        esc(s.service || "") +
        "' data-key='" +
        esc(s.instance_key || "") +
        "'>Logs</button>",
      config:
        "<button class='btn btn-xs btn-sm btn-outline-secondary view-service-config' data-service='" +
        esc(s.service || "") +
        "' data-key='" +
        esc(s.instance_key || "") +
        "' data-install-root='" +
        esc(s.install_root || "") +
        "' data-config-roots='" +
        esc(JSON.stringify(Array.isArray(s.config_roots) ? s.config_roots : [])) +
        "' data-config-files='" +
        esc(JSON.stringify(Array.isArray(s.config_files) ? s.config_files : [])) +
        "' data-log-targets='" +
        esc(JSON.stringify(Array.isArray(s.log_targets) ? s.log_targets : [])) +
        "' data-safe-config='" +
        esc(JSON.stringify(s.safe_config && typeof s.safe_config === "object" ? s.safe_config : {})) +
        "'>Config</button>",
      edit:
        "<button class='btn btn-xs btn-sm btn-outline-primary edit-service' data-host='" +
        esc(s.host || "") +
        "' data-service='" +
        esc(s.service || "") +
        "' data-key='" +
        esc(s.instance_key || "") +
        "' data-product='" +
        esc((s.group && s.group.product) || "") +
        "' data-client='" +
        esc((s.group && s.group.client) || "") +
        "' data-links='" +
        esc(JSON.stringify(toSafeLinksArray(s.links || []))) +
        "'>Edit</button>",
      delete:
        String(s.status || "").toLowerCase() === "dead"
          ? "<button class='btn btn-xs btn-sm btn-outline-danger delete-service' data-host='" +
            esc(s.host || "") +
            "' data-service='" +
            esc(s.service || "") +
            "' data-key='" +
            esc(s.instance_key || "") +
            "'>Delete</button>"
          : "-",
    }));

  if (!servicesTable) {
    servicesTable = $("#servicesTable").DataTable({
      data: rows,
      columns: [
        { data: "service" },
        { data: "host" },
        { data: "pid" },
        { data: "tags" },
        { data: "groups" },
        { data: "links" },
        { data: "status" },
        { data: "heartbeat" },
        { data: "logs" },
        { data: "config" },
        { data: "edit" },
        { data: "delete" },
      ],
      order: [[0, "asc"]],
      pageLength: 25,
      deferRender: true,
    });
  } else {
    servicesTable.clear();
    servicesTable.rows.add(rows);
    servicesTable.draw(false);
  }
}

function upsertEnvTable(rowsIn) {
  const rows = (rowsIn || [])
    .filter((s) => envAllowed(s.environment || "unassigned") && productAllowed(resolveProduct(s, s.host_tags || {})))
    .map((s) => ({
      environment: s.environment || "unassigned",
      service: (s.service || "unknown") + "(" + (s.instance_key || "?") + ")",
      host: s.host || "-",
      pid: s.pid == null ? "-" : String(s.pid),
      tags: formatTags(s.tags),
      groups: "product=" + ((s.group && s.group.product) || "-") + ", client=" + ((s.group && s.group.client) || "-"),
      links: formatLinks(s.links),
      status: badge(s.status || "unknown"),
      heartbeat: s.heartbeat || "-",
      logs:
        "<button type='button' class='btn btn-xs btn-sm btn-outline-dark open-log-viewer' data-host='" +
        esc(s.host || "") +
        "' data-service='" +
        esc(s.service || "") +
        "' data-key='" +
        esc(s.instance_key || "") +
        "'>Logs</button>",
      config:
        "<button class='btn btn-xs btn-sm btn-outline-secondary view-service-config' data-service='" +
        esc(s.service || "") +
        "' data-key='" +
        esc(s.instance_key || "") +
        "' data-install-root='" +
        esc(s.install_root || "") +
        "' data-config-roots='" +
        esc(JSON.stringify(Array.isArray(s.config_roots) ? s.config_roots : [])) +
        "' data-config-files='" +
        esc(JSON.stringify(Array.isArray(s.config_files) ? s.config_files : [])) +
        "' data-log-targets='" +
        esc(JSON.stringify(Array.isArray(s.log_targets) ? s.log_targets : [])) +
        "' data-safe-config='" +
        esc(JSON.stringify(s.safe_config && typeof s.safe_config === "object" ? s.safe_config : {})) +
        "'>Config</button>",
      edit:
        "<button class='btn btn-xs btn-sm btn-outline-primary edit-service' data-host='" +
        esc(s.host || "") +
        "' data-service='" +
        esc(s.service || "") +
        "' data-key='" +
        esc(s.instance_key || "") +
        "' data-product='" +
        esc((s.group && s.group.product) || "") +
        "' data-client='" +
        esc((s.group && s.group.client) || "") +
        "' data-links='" +
        esc(JSON.stringify(toSafeLinksArray(s.links || []))) +
        "'>Edit</button>",
      delete:
        String(s.status || "").toLowerCase() === "dead"
          ? "<button class='btn btn-xs btn-sm btn-outline-danger delete-service' data-host='" +
            esc(s.host || "") +
            "' data-service='" +
            esc(s.service || "") +
            "' data-key='" +
            esc(s.instance_key || "") +
            "'>Delete</button>"
          : "-",
    }));

  if (!envTable) {
    envTable = $("#envTable").DataTable({
      data: rows,
      columns: [
        { data: "environment" },
        { data: "service" },
        { data: "host" },
        { data: "pid" },
        { data: "tags" },
        { data: "groups" },
        { data: "links" },
        { data: "status" },
        { data: "heartbeat" },
        { data: "logs" },
        { data: "config" },
        { data: "edit" },
        { data: "delete" },
      ],
      order: [
        [0, "asc"],
        [1, "asc"],
      ],
      pageLength: 25,
      deferRender: true,
    });
  } else {
    envTable.clear();
    envTable.rows.add(rows);
    envTable.draw(false);
  }
}

function ensureEditModal() {
  if (editModal) return editModal;
  const el = document.getElementById("editServiceModal");
  if (!el) return null;
  editModal = new bootstrap.Modal(el);
  return editModal;
}

function renderLinkRows(links) {
  linksTableBody.innerHTML = "";
  const arr = Array.isArray(links) && links.length ? links : [{ label: "", url: "" }];
  arr.forEach((lnk) => {
    const tr = document.createElement("tr");
    tr.className = "align-middle";
    tr.innerHTML =
      "<td><input type='text' class='form-control form-control-sm link-label' value='" +
      esc(lnk.label || "") +
      "' placeholder='UI, Logs, Metrics' /></td>" +
      "<td><input type='text' class='form-control form-control-sm link-url' value='" +
      esc(lnk.url || "") +
      "' placeholder='https://...'/></td>" +
      "<td class='text-end'><button type='button' class='btn btn-sm btn-outline-danger remove-link-row'>&times;</button></td>";
    linksTableBody.appendChild(tr);
  });
}

function collectLinksFromForm() {
  const rows = Array.from(linksTableBody.querySelectorAll("tr"));
  const result = [];
  rows.forEach((tr) => {
    const label = (tr.querySelector(".link-label") || {}).value || "";
    const url = (tr.querySelector(".link-url") || {}).value || "";
    if (label || url) result.push({ label, url });
  });
  return result;
}

let editModalWired = false;
function wireEditModalOnce() {
  if (editModalWired || !addLinkRowBtn || !saveServiceMetaBtn) return;
  editModalWired = true;
  addLinkRowBtn.addEventListener("click", () => {
    const current = collectLinksFromForm();
    current.push({ label: "", url: "" });
    renderLinkRows(current);
  });
  linksTableBody.addEventListener("click", (e) => {
    const t = e.target;
    if (t && t.classList && t.classList.contains("remove-link-row")) {
      const tr = t.closest("tr");
      if (tr) tr.remove();
    }
  });
  saveServiceMetaBtn.addEventListener("click", async () => {
    const modal = ensureEditModal();
    if (!modal) return;
    const product = editProductInput.value.trim();
    const client = editClientInput.value.trim();
    const links = collectLinksFromForm();
    try {
      const res = await fetch("/api/v1/agents/" + encodeURIComponent(editHost) + "/services/metadata", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
        },
        credentials: "include",
        body: JSON.stringify({
          service_type: editServiceType,
          instance_key: editInstanceKey,
          group: { product, client },
          links,
        }),
      });
      if (!res.ok) {
        setStatus("Edit failed: HTTP " + res.status, "err");
        return;
      }
      modal.hide();
      setStatus("Service metadata updated", "ok");
      await load({ silent: true });
    } catch (e) {
      setStatus("Edit failed: " + (e && e.message ? e.message : e), "err");
    }
  });
}

function openEditServiceModal(opts) {
  const modal = ensureEditModal();
  if (!modal) return;
  editHost = opts.host || "";
  editServiceType = opts.serviceType || "";
  editInstanceKey = opts.instanceKey || "";
  if (editProductInput) editProductInput.value = opts.product || "";
  if (editClientInput) editClientInput.value = opts.client || "";
  renderLinkRows(toSafeLinksArray(opts.links || []));
  document.getElementById("editServiceModalLabel").textContent =
    "Edit groups & links - " + (editServiceType || "?") + " (" + (editInstanceKey || "?") + ")";
  wireEditModalOnce();
  modal.show();
}

function ensureConfigModal() {
  if (configModal) return configModal;
  const el = document.getElementById("viewConfigModal");
  if (!el) return null;
  configModal = new bootstrap.Modal(el);
  return configModal;
}

function openConfigModal(opts) {
  const modal = ensureConfigModal();
  if (!modal) return;
  const title = document.getElementById("viewConfigModalLabel");
  if (title) title.textContent = "Service config - " + (opts.serviceType || "?") + " (" + (opts.instanceKey || "?") + ")";
  if (cfgInstallRoot) cfgInstallRoot.textContent = prettyOrDash(opts.installRoot || "");
  if (cfgConfigRoots) cfgConfigRoots.textContent = prettyOrDash(opts.configRoots || []);
  if (cfgConfigFiles) cfgConfigFiles.textContent = prettyOrDash(opts.configFiles || []);
  if (cfgLogTargets) cfgLogTargets.textContent = prettyOrDash(opts.logTargets || []);
  if (cfgSafeConfig) cfgSafeConfig.textContent = prettyOrDash(opts.safeConfig || {});
  modal.show();
}

function catalogPlatformFromModal() {
  const el = document.getElementById("smokeJobPlatformLabel");
  if (!el || !el.textContent) return "";
  const m = el.textContent.match(/commands\/([^/]+)\//);
  return m ? m[1] : "";
}

async function loadPackageJobCommandsForModal() {
  const sel = document.getElementById("packageJobCommandSelect");
  if (!sel) return;
  sel.innerHTML = "";
  packageJobSelectOptions = [];
  const optLoad = document.createElement("option");
  optLoad.value = "";
  optLoad.textContent = "Loading catalog…";
  sel.appendChild(optLoad);
  sel.disabled = true;
  try {
    const pkgUrl =
      runSmokeHost && runSmokeHost.length
        ? "/api/v1/packages?agent_id=" + encodeURIComponent(runSmokeHost)
        : "/api/v1/packages";
    const pr = await fetch(pkgUrl, { credentials: "include" });
    const prText = await pr.text();
    if (!pr.ok) throw new Error("GET /packages HTTP " + pr.status + " " + prText.slice(0, 240));
    const pdata = JSON.parse(prText);
    const catalogPlatform = pdata.platform || runSmokeHostPlatform || "";
    const platformHint = document.getElementById("smokeJobPlatformLabel");
    if (platformHint) {
      platformHint.textContent = catalogPlatform
        ? "Host OS: " +
          catalogPlatform +
          " — showing commands/*.zip (cross-platform) + commands/" +
          catalogPlatform +
          "/"
        : "Select a host to filter install scripts (.sh vs .ps1/.cmd)";
    }
    const packages = Array.isArray(pdata.packages) ? pdata.packages : [];
    const zipPackages = packages.filter((p) => p && p.kind === "zip" && p.package_key);
    const rows = [];
    const platformQs = catalogPlatform ? "?platform=" + encodeURIComponent(catalogPlatform) : "";
    const agentQs = runSmokeHost ? (platformQs ? "&" : "?") + "agent_id=" + encodeURIComponent(runSmokeHost) : "";
    const metaQuery = platformQs + agentQs;
    for (const p of zipPackages) {
      const key = String(p.package_key);
      const pkgPlatform = String(p.platform || catalogPlatform || "");
      const [cRes, mRes] = await Promise.all([
        fetch("/api/v1/packages/" + encodeURIComponent(key) + "/commands" + metaQuery, { credentials: "include" }),
        fetch("/api/v1/packages/" + encodeURIComponent(key) + "/artifact-meta" + metaQuery, { credentials: "include" }),
      ]);
      const cText = await cRes.text();
      const mText = await mRes.text();
      if (!cRes.ok || !mRes.ok) continue;
      const cdata = JSON.parse(cText);
      const mdata = JSON.parse(mText);
      const cmds = Array.isArray(cdata.commands) ? cdata.commands : [];
      for (const cmd of cmds) {
        if (!cmd || !cmd.command_ref || !cmd.entry_relative_path) continue;
        rows.push({
          package_key: key,
          platform: pkgPlatform,
          catalog_scope: String(mdata.catalog_scope || p.catalog_scope || "cross_platform"),
          artifact_path_suffix_template: mdata.artifact_path_suffix_template
            ? String(mdata.artifact_path_suffix_template)
            : "",
          command_ref: String(cmd.command_ref),
          entry_relative_path: String(cmd.entry_relative_path),
          sha256: String(mdata.sha256 || ""),
          size_bytes: mdata.size_bytes != null ? Number(mdata.size_bytes) : null,
          disruptive: Boolean(cmd.disruptive),
        });
      }
    }
    packageJobSelectOptions = rows;
    sel.innerHTML = "";
    if (!rows.length) {
      const o = document.createElement("option");
      o.value = "";
      o.textContent = "(No install script for this host — add commands/<pkg>.zip with install.sh and/or install.ps1)";
      sel.appendChild(o);
      sel.disabled = true;
      return;
    }
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Select a command…";
    sel.appendChild(placeholder);
    rows.forEach((row, idx) => {
      const o = document.createElement("option");
      o.value = String(idx);
      o.textContent = row.command_ref + "  ← " + row.entry_relative_path;
      sel.appendChild(o);
    });
    sel.disabled = false;
  } catch (e) {
    sel.innerHTML = "";
    const o = document.createElement("option");
    o.value = "";
    o.textContent = "Catalog error: " + (e && e.message ? e.message : e);
    sel.appendChild(o);
    sel.disabled = true;
  }
}

function ensureRunSmokeModal() {
  if (runSmokeModal) return runSmokeModal;
  const el = document.getElementById("runSmokeCommandModal");
  if (!el) return null;
  runSmokeModal = new bootstrap.Modal(el);
  return runSmokeModal;
}

function wireRunSmokeModalOnce() {
  if (wireRunSmokeModalOnce._wired) return;
  wireRunSmokeModalOnce._wired = true;
  const btn = document.getElementById("confirmSmokeJobBtn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    const host = runSmokeHost;
    const out = document.getElementById("smokeJobResult");
    if (!host) {
      if (out) out.textContent = "No host selected.";
      return;
    }
    if (out) out.textContent = "";
    const sel = document.getElementById("packageJobCommandSelect");
    const rawIdx = sel && sel.value !== "" && sel.value != null ? Number(sel.value) : NaN;
    const choice = Number.isFinite(rawIdx) && packageJobSelectOptions[rawIdx] ? packageJobSelectOptions[rawIdx] : null;
    if (!choice || !choice.sha256) {
      if (out) out.textContent = "Select a command from the list.";
      setStatus("Package job: select a command", "err");
      return;
    }
    if (out) out.textContent = "Queueing job…";
    try {
      const rel = String(choice.entry_relative_path || "");
      const dot = rel.lastIndexOf(".");
      const ext = dot >= 0 ? rel.slice(dot).toLowerCase() : "";
      let entryKind = "exe";
      if (ext === ".bat" || ext === ".cmd") entryKind = "bat_cmd";
      else if (ext === ".sh" || ext === ".bash") entryKind = "shell";
      else if (ext === ".ps1") entryKind = "powershell";
      const base = window.location.origin;
      let artifactUrl = "";
      if (choice.artifact_path_suffix_template) {
        artifactUrl = base + choice.artifact_path_suffix_template.replace("{agent_id}", encodeURIComponent(host));
      } else if (choice.catalog_scope === "platform") {
        const plat = String(choice.platform || runSmokeHostPlatform || "");
        artifactUrl =
          base +
          "/api/v1/agents/" +
          encodeURIComponent(host) +
          "/command-bundles/" +
          encodeURIComponent(plat) +
          "/" +
          encodeURIComponent(choice.package_key) +
          ".zip";
      } else {
        artifactUrl =
          base +
          "/api/v1/agents/" +
          encodeURIComponent(host) +
          "/command-bundles/" +
          encodeURIComponent(choice.package_key) +
          ".zip";
      }
      const body = {
        type: "package_command",
        targets: { agent_ids: [host] },
        command_ref: choice.command_ref,
        package_version: "catalog",
        package: {
          package_key: choice.package_key,
          artifact: {
            kind: "zip",
            url: artifactUrl,
            sha256: choice.sha256,
            size_bytes: Number.isFinite(choice.size_bytes) ? choice.size_bytes : null,
          },
        },
        entry: { relative_path: choice.entry_relative_path, kind: entryKind },
        policy: {
          require_user_approval: !!(document.getElementById("packageJobRequireApproval") && document.getElementById("packageJobRequireApproval").checked),
        },
        timeout_seconds: 300,
        disruptive: Boolean(choice.disruptive),
      };
      const jobRes = await fetch("/api/v1/jobs", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(body),
      });
      const jobText = await jobRes.text();
      let jobPayload = {};
      try {
        jobPayload = JSON.parse(jobText);
      } catch (_) {
        jobPayload = {};
      }
      if (!jobRes.ok) {
        if (out) {
          out.textContent =
            "Create job failed: HTTP " + jobRes.status + "\n" + (jobPayload.error || jobPayload.message || jobText);
        }
        setStatus("Package job: create failed", "err");
        return;
      }
      const jobId = jobPayload.job_id || "";
      if (out) {
        out.textContent =
          "Queued package job " +
          (jobId || "?") +
          " — open Host activity → Job runs to watch progress.";
      }
      setStatus("Package job queued: " + (jobPayload.job_id || "?"), "ok");
    } catch (e) {
      if (out) out.textContent = "Error: " + (e && e.message ? e.message : e);
      setStatus("Package job queue failed", "err");
    }
  });
}

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function msBetween(isoA, isoB) {
  if (!isoA || !isoB) return null;
  const a = Date.parse(isoA);
  const b = Date.parse(isoB);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, b - a);
}

function formatJobDuration(job) {
  if (job.duration_seconds != null) return job.duration_seconds + "s";
  const ms = msBetween(job.created_at, job.result_at || job.updated_at);
  if (ms == null) return "";
  if (ms < 1000) return ms + "ms";
  return (ms / 1000).toFixed(1) + "s";
}

function formatStepDuration(ms) {
  if (ms == null) return "";
  if (ms < 1000) return ms + "ms";
  return (ms / 1000).toFixed(1) + "s";
}

function jobRunListStatusClass(status) {
  const st = String(status || "");
  if (st === "succeeded") return "succeeded";
  if (st === "failed" || st === "user_rejected" || st === "cancelled") return "failed";
  if (st === "running" || st === "downloading") return "running";
  return "queued";
}

function stepIcon(status) {
  if (status === "completed") return "✓";
  if (status === "failed") return "✕";
  if (status === "in_progress") return "";
  return "○";
}

function classifyLogLine(line) {
  const t = String(line || "");
  if (t.startsWith("[stderr]")) return "stderr";
  if (/^\[ERROR\]/i.test(t) || /^Error:/i.test(t)) return "error";
  if (/^\[WARN\]/i.test(t)) return "warn";
  if (/^\[OK\]/i.test(t)) return "ok";
  if (/^(npm |pm2 |curl |sudo |Running |Installing )/i.test(t)) return "cmd";
  return "";
}

function buildJobSteps(job) {
  const states = Array.isArray(job.state_events) ? job.state_events : [];
  const status = String(job.status || "queued");
  const terminal = JOB_TERMINAL.has(status);
  const at = (name) => {
    const ev = states.find((s) => s && s.state === name);
    return ev && ev.at ? ev.at : null;
  };
  const has = (name) => states.some((s) => s && s.state === name);
  const created = job.created_at;
  const downloadAt = at("downloading");
  const runningAt = at("running");
  const finished = job.result_at || (terminal ? job.updated_at : null);
  const entry = (job.entry && job.entry.relative_path) || job.command_ref || "install script";
  const runName = /^Run /i.test(entry) ? entry : "Run " + entry;

  const downloadDone = has("downloading") && (has("running") || terminal);
  const downloadActive = status === "downloading";
  const runActive = status === "running";
  const runFailed =
    status === "failed" || (terminal && status !== "succeeded" && status !== "deferred" && job.exit_code != null && job.exit_code !== 0);
  const runSucceeded = status === "succeeded";

  return [
    {
      id: "setup",
      name: "Set up job",
      status: created ? "completed" : "pending",
      duration_ms: msBetween(created, downloadAt || runningAt),
      log: "",
      expanded: false,
    },
    {
      id: "download",
      name: "Download package",
      status: downloadActive ? "in_progress" : downloadDone ? "completed" : "pending",
      duration_ms: msBetween(downloadAt, runningAt),
      log: "",
      expanded: false,
    },
    {
      id: "run",
      name: runName,
      status: runActive ? "in_progress" : runFailed ? "failed" : runSucceeded ? "completed" : terminal ? "failed" : "pending",
      duration_ms: msBetween(runningAt, finished),
      log: job.log_text != null ? String(job.log_text) : "",
      expanded: runActive || runFailed || !terminal,
    },
    {
      id: "complete",
      name: "Complete job",
      status: !terminal ? "pending" : runSucceeded ? "completed" : "failed",
      duration_ms: null,
      log:
        terminal && job.reason
          ? "reason: " + job.reason + (job.exit_code != null ? "\nexit_code: " + job.exit_code : "")
          : "",
      expanded: terminal && !!job.reason,
    },
  ];
}

function renderJobLogLines(logText) {
  const raw = String(logText || "");
  if (!raw.trim()) {
    return '<div class="job-log-line"><span class="job-log-ln"></span><span class="job-log-tx">(no output yet)</span></div>';
  }
  const lines = raw.split("\n");
  let html = "";
  for (let i = 0; i < lines.length; i++) {
    const cls = classifyLogLine(lines[i]);
    html +=
      '<div class="job-log-line' +
      (cls ? " " + cls : "") +
      '"><span class="job-log-ln">' +
      (i + 1) +
      '</span><span class="job-log-tx">' +
      escapeHtml(lines[i]) +
      "</span></div>";
  }
  return html;
}

function renderJobRunnerDetail(job) {
  const main = document.getElementById("hostJobRunnerMain");
  if (!main) return;
  if (!job) {
    main.innerHTML = '<div class="job-run-empty">Select a job run on the left.</div>';
    return;
  }

  const status = String(job.status || "?");
  const duration = formatJobDuration(job);
  const steps = buildJobSteps(job);
  const truncNote =
    job.log_text_truncated_chars != null && job.log_text_truncated_chars > 0
      ? " · log truncated (" + job.log_text_truncated_chars + " chars omitted)"
      : "";

  let stepsHtml = "";
  for (const step of steps) {
    const expanded = step.expanded ? " job-step-expanded" : "";
    stepsHtml +=
      '<section class="job-step job-step-' +
      step.status +
      expanded +
      '">' +
      '<button type="button" class="job-step-header" aria-expanded="' +
      (step.expanded ? "true" : "false") +
      '">' +
      '<span class="job-step-icon" aria-hidden="true">' +
      stepIcon(step.status) +
      "</span>" +
      '<span class="job-step-name">' +
      escapeHtml(step.name) +
      "</span>" +
      '<span class="job-step-duration">' +
      escapeHtml(formatStepDuration(step.duration_ms)) +
      "</span></button>" +
      '<div class="job-step-log">' +
      renderJobLogLines(step.log) +
      "</div></section>";
  }

  main.innerHTML =
    '<header class="job-run-header">' +
    '<h6 class="job-run-title">' +
    escapeHtml(job.command_ref || job.job_id || "Job") +
    "</h6>" +
    '<div class="job-run-header-meta">' +
    '<span class="job-run-badge ' +
    escapeHtml(status) +
    '">' +
    escapeHtml(status) +
    "</span><span>" +
    escapeHtml(job.job_id || "") +
    (duration ? " · " + escapeHtml(duration) : "") +
    (job.exit_code != null ? " · exit " + escapeHtml(job.exit_code) : "") +
    escapeHtml(truncNote) +
    "</span></div></header>" +
    '<div class="job-run-steps">' +
    stepsHtml +
    "</div>" +
    '<details class="job-run-details"><summary>Job details (metadata)</summary><pre>' +
    escapeHtml(JSON.stringify(job, null, 2)) +
    "</pre></details>";

  main.querySelectorAll(".job-step-header").forEach((btn) => {
    btn.addEventListener("click", () => {
      const section = btn.closest(".job-step");
      if (!section) return;
      section.classList.toggle("job-step-expanded");
      btn.setAttribute("aria-expanded", section.classList.contains("job-step-expanded") ? "true" : "false");
    });
  });

  scrollJobRunnerToBottom(main);
}

function scrollJobRunnerToBottom(main) {
  const follow = document.getElementById("hostJobRunFollowToggle");
  if (follow && !follow.checked) return;
  const steps = (main || document.getElementById("hostJobRunnerMain"))?.querySelector(".job-run-steps");
  if (steps) steps.scrollTop = steps.scrollHeight;
}

function renderJobRunnerList(jobs, selectedId) {
  const list = document.getElementById("hostJobRunList");
  if (!list) return;
  if (!Array.isArray(jobs) || !jobs.length) {
    list.innerHTML = '<li class="job-run-empty">No package_command jobs for this host yet.</li>';
    return;
  }
  list.innerHTML = "";
  jobs.forEach((j) => {
    if (!j || !j.job_id) return;
    const li = document.createElement("li");
    li.className = "job-run-item" + (j.job_id === selectedId ? " active" : "");
    li.setAttribute("role", "option");
    li.setAttribute("data-job-id", j.job_id);
    const st = String(j.status || "?");
    const when = String(j.created_at || "").slice(0, 19).replace("T", " ");
    li.innerHTML =
      '<span class="job-run-item-status ' +
      jobRunListStatusClass(st) +
      '" aria-hidden="true"></span>' +
      '<div class="job-run-item-body">' +
      '<div class="job-run-item-title">' +
      escapeHtml(j.command_ref || j.job_id) +
      "</div>" +
      '<div class="job-run-item-meta">' +
      escapeHtml(j.job_id) +
      " · " +
      escapeHtml(st) +
      (when ? " · " + escapeHtml(when) : "") +
      "</div></div>";
    li.addEventListener("click", () => {
      hostJobRunSelectedId = j.job_id;
      renderJobRunnerList(hostJobRunsCache, hostJobRunSelectedId);
      renderJobRunnerDetail(j);
      fetchHostJobDetail(j.job_id).catch(() => {});
    });
    list.appendChild(li);
  });
}

async function fetchHostJobDetail(jobId) {
  const jid = String(jobId || "").trim();
  if (!jid) return null;
  const res = await fetch("/api/v1/ui/jobs/" + encodeURIComponent(jid), { credentials: "include" });
  const text = await res.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch (_) {
    data = {};
  }
  if (!res.ok) throw new Error(data.error || data.message || "HTTP " + res.status);
  const job = data.job != null ? data.job : data;
  const idx = hostJobRunsCache.findIndex((j) => j && j.job_id === jid);
  if (idx >= 0) hostJobRunsCache[idx] = job;
  else hostJobRunsCache.unshift(job);
  if (hostJobRunSelectedId === jid) renderJobRunnerDetail(job);
  return job;
}

function stopHostJobRunAuto() {
  if (hostJobRunAutoTimer) clearInterval(hostJobRunAutoTimer);
  hostJobRunAutoTimer = null;
}

function startHostJobRunAuto() {
  stopHostJobRunAuto();
  hostJobRunAutoTimer = setInterval(() => {
    if (!hostActivityAgentId) return;
    loadHostJobsPanel({ silent: true }).catch(() => {});
  }, JOB_RUNNER_AUTO_MS);
}

function jobNeedsPolling(job) {
  if (!job) return false;
  return !JOB_TERMINAL.has(String(job.status || ""));
}

function stopHostLogTextAuto() {
  if (hostLogTextAutoTimer) clearInterval(hostLogTextAutoTimer);
  if (hostLogTextLabelTimer) clearInterval(hostLogTextLabelTimer);
  hostLogTextAutoTimer = null;
  hostLogTextLabelTimer = null;
  const statusLabel = document.getElementById("hostLogTextStatusLabel");
  if (statusLabel) statusLabel.textContent = "";
}

function startHostLogTextAuto() {
  stopHostLogTextAuto();
  hostLogTextAutoStartedAt = Date.now();
  hostLogTextAutoTimer = setInterval(() => {
    hostLogTextAutoStartedAt = Date.now();
    loadHostLogTextPanel().catch(() => {});
  }, HOST_LOG_TEXT_AUTO_MS);
  hostLogTextLabelTimer = setInterval(() => {
    const statusLabel = document.getElementById("hostLogTextStatusLabel");
    if (!statusLabel) return;
    const sec = Math.max(0, Math.ceil((HOST_LOG_TEXT_AUTO_MS - (Date.now() - hostLogTextAutoStartedAt)) / 1000));
    statusLabel.textContent = "next refresh in " + sec + "s";
  }, 250);
}

async function loadHostLogTextPanel() {
  const agentId = hostActivityAgentId;
  const typeEl = document.getElementById("hostLogTextTypeSel");
  const modeEl = document.getElementById("hostLogTextModeSel");
  const linesEl = document.getElementById("hostLogTextLinesInp");
  const body = document.getElementById("hostLogTextBody");
  if (!typeEl || !modeEl || !linesEl || !body) return;
  const type = String(typeEl.value || "host_events");
  const mode = String(modeEl.value || "tail");
  const lines = Math.max(1, Math.min(10000, Number(linesEl.value || 200)));
  if (type === "host_events" && !agentId) {
    body.textContent = "agent_id is required for host_events.";
    return;
  }
  const qs = new URLSearchParams({ type, mode, lines: String(lines), format: "json" });
  if (agentId) qs.set("agent_id", agentId);
  try {
    const res = await fetch("/api/v1/log-text?" + qs.toString(), { credentials: "include" });
    let payload = {};
    try {
      payload = await res.json();
    } catch (_) {
      payload = {};
    }
    if (!res.ok) throw new Error(payload.error || payload.message || ("HTTP " + res.status));
    body.textContent = String(payload.content != null ? payload.content : "");
  } catch (e) {
    body.textContent = "Load failed: " + (e && e.message ? e.message : e);
  }
}

async function loadHostJobsPanel(opts) {
  const agentId = hostActivityAgentId;
  const statusEl = document.getElementById("hostJobsStatusLabel");
  const list = document.getElementById("hostJobRunList");
  const main = document.getElementById("hostJobRunnerMain");
  if (!agentId || !list) return;
  const silent = !!(opts && opts.silent);
  const prevSelected = hostJobRunSelectedId;
  if (statusEl && !silent) statusEl.textContent = "Loading…";
  try {
    const res = await fetch(
      "/api/v1/ui/agents/" + encodeURIComponent(agentId) + "/jobs?limit=40&full=1",
      { credentials: "include" },
    );
    const text = await res.text();
    let data = {};
    try {
      data = JSON.parse(text);
    } catch (_) {
      data = {};
    }
    if (!res.ok) throw new Error(data.error || data.message || ("HTTP " + res.status));
    hostJobRunsCache = Array.isArray(data.jobs) ? data.jobs : [];
    let selected = prevSelected;
    if (!selected || !hostJobRunsCache.some((j) => j && j.job_id === selected)) {
      selected = hostJobRunsCache[0] && hostJobRunsCache[0].job_id ? hostJobRunsCache[0].job_id : "";
    }
    hostJobRunSelectedId = selected;
    renderJobRunnerList(hostJobRunsCache, hostJobRunSelectedId);
    const selectedJob = hostJobRunsCache.find((j) => j && j.job_id === hostJobRunSelectedId) || null;
    if (selectedJob) {
      if (jobNeedsPolling(selectedJob)) {
        await fetchHostJobDetail(hostJobRunSelectedId);
      } else {
        renderJobRunnerDetail(selectedJob);
      }
    } else if (main) {
      main.innerHTML = '<div class="job-run-empty">Select a job run on the left.</div>';
    }
    const polling = hostJobRunsCache.some(jobNeedsPolling);
    if (polling) startHostJobRunAuto();
    else stopHostJobRunAuto();
    if (statusEl) {
      statusEl.textContent = hostJobRunsCache.length
        ? hostJobRunsCache.length + " run(s)" + (polling ? " · live" : "")
        : "No jobs";
    }
  } catch (e) {
    if (list) list.innerHTML = '<li class="job-run-empty">Error: ' + escapeHtml(e.message || e) + "</li>";
    if (main) main.innerHTML = '<div class="job-run-empty">Failed to load jobs.</div>';
    if (statusEl) statusEl.textContent = "Error";
    stopHostJobRunAuto();
  }
}

function ensureHostActivityModal() {
  if (hostActivityModal) return hostActivityModal;
  const el = document.getElementById("hostActivityModal");
  if (!el) return null;
  hostActivityModal = new bootstrap.Modal(el);
  return hostActivityModal;
}

function openHostActivityModal(agentId) {
  const id = String(agentId || "").trim();
  if (!id) return;
  hostActivityAgentId = id;
  stopHostLogTextAuto();
  const autoT = document.getElementById("hostLogTextAutoToggle");
  if (autoT) autoT.checked = false;
  const lbl = document.getElementById("hostActivityHostLabel");
  if (lbl) lbl.textContent = id;
  const link = document.getElementById("hostActivityOpenTabLink");
  if (link) {
    const u = new URL("/log-upload-viewer", window.location.origin);
    u.searchParams.set("agent_id", id);
    link.href = u.toString();
  }
  wireHostActivityModalOnce();
  const modal = ensureHostActivityModal();
  loadHostLogTextPanel().catch(() => {});
  loadHostJobsPanel().catch(() => {});
  if (modal) modal.show();
}

function wireHostActivityModalOnce() {
  if (wireHostActivityModalOnce._wired) return;
  wireHostActivityModalOnce._wired = true;
  const modalEl = document.getElementById("hostActivityModal");
  if (modalEl) {
    modalEl.addEventListener("hidden.bs.modal", () => {
      stopHostLogTextAuto();
      stopHostJobRunAuto();
    });
  }
  const loadBtn = document.getElementById("hostLogTextLoadBtn");
  if (loadBtn) {
    loadBtn.addEventListener("click", () => {
      loadHostLogTextPanel().catch(() => {});
    });
  }
  const autoToggle = document.getElementById("hostLogTextAutoToggle");
  if (autoToggle) {
    autoToggle.addEventListener("change", () => {
      if (autoToggle.checked) startHostLogTextAuto();
      else stopHostLogTextAuto();
    });
  }
  const typeSel = document.getElementById("hostLogTextTypeSel");
  if (typeSel) {
    typeSel.addEventListener("change", () => {
      if (String(typeSel.value || "") === "host_events" && !hostActivityAgentId) {
        const statusLabel = document.getElementById("hostLogTextStatusLabel");
        if (statusLabel) statusLabel.textContent = "host_events requires agent";
      }
    });
  }
  const jobsRefresh = document.getElementById("hostJobsRefreshBtn");
  if (jobsRefresh) {
    jobsRefresh.addEventListener("click", () => {
      loadHostJobsPanel().catch(() => {});
    });
  }
  const jobTabBtn = document.getElementById("host-tab-jobs");
  if (jobTabBtn) {
    jobTabBtn.addEventListener("shown.bs.tab", () => {
      if (hostActivityAgentId) loadHostJobsPanel().catch(() => {});
    });
  }
}

async function load(opts) {
  if (loadInFlight) return loadInFlight;
  loadInFlight = (async () => {
  const silent = !!(opts && opts.silent);
  try {
    if (!silent) setStatus("Loading...", "muted");
    const meRes = await fetch("/auth/me", { credentials: "include" });
    if (!meRes.ok) {
      window.location.href = "/login";
      return;
    }
    const meData = await meRes.json();
    setUserInfo(meData && meData.user ? meData.user : null);
    const [hostsRes, servicesRes] = await Promise.all([
      fetch("/api/v1/hosts/summary", { credentials: "include" }),
      fetch("/api/v1/services/list", { credentials: "include" }),
    ]);
    if (!hostsRes.ok || !servicesRes.ok) {
      return setStatus("Request failed: HTTP " + [hostsRes.status, servicesRes.status].join(","), "err");
    }
    const hostsData = await hostsRes.json();
    const servicesData = await servicesRes.json();
    const deriveEnvironmentRows = (rows) =>
      (rows || []).map((r) => ({
        ...r,
        environment: resolveEnv(r, r.host_tags || {}),
      }));
    const hostsAll = hostsData.hosts || [];
    const servicesAll = servicesData.services || [];
    const envAllRows = deriveEnvironmentRows(servicesAll);
    buildEnvFilterOptions(envAllRows);
    buildProductFilterOptions(servicesAll);
    const snapshot = JSON.stringify({
      hosts: hostsAll,
      services: servicesAll,
      env: envAllRows,
      filter: Array.from(selectedEnvironments).sort(),
      productFilter: Array.from(selectedProducts).sort(),
    });
    const hostRows = (hostsAll || []).filter((h) => {
      const services = Array.isArray(h.services) ? h.services : [];
      if (!services.length) return true;
      return services.some((s) => envAllowed(resolveEnv(s, h.tags || {})) && productAllowed(resolveProduct(s, h.tags || {})));
    }).length;
    const svcRows = (servicesAll || []).filter((s) => envAllowed(resolveEnv(s, s.host_tags || {})) && productAllowed(resolveProduct(s, s.host_tags || {}))).length;
    const envRows = (envAllRows || []).filter((s) => envAllowed(s.environment || "unassigned") && productAllowed(resolveProduct(s, s.host_tags || {}))).length;
    const filterNote = selectedEnvironments.size ? " | env filter: " + Array.from(selectedEnvironments).join(", ") : "";
    const productFilterNote = selectedProducts.size ? " | product filter: " + Array.from(selectedProducts).join(", ") : "";
    if (silent && snapshot === lastUiSnapshot) {
      setStatus(
        "Updated at " +
          new Date().toLocaleTimeString() +
          " | rows: hosts " +
          hostRows +
          ", services " +
          svcRows +
          ", env " +
          envRows +
          filterNote +
          productFilterNote,
        "ok",
      );
      return;
    }
    lastUiSnapshot = snapshot;
    upsertHostsTable(hostsAll);
    upsertServicesTable(servicesAll);
    upsertEnvTable(envAllRows);

    setStatus(
      "Updated at " +
        new Date().toLocaleTimeString() +
        " | rows: hosts " +
        hostRows +
        ", services " +
        svcRows +
        ", env " +
        envRows +
        filterNote +
        productFilterNote,
      "ok",
    );
  } catch (e) {
    setStatus("Request error: " + (e && e.message ? e.message : e), "err");
  } finally {
    loadInFlight = null;
  }
  })();
  return loadInFlight;
}

logoutBtn.addEventListener("click", async () => {
  try {
    await fetch("/auth/logout", { method: "POST", credentials: "include" });
    window.location.href = "/login";
  } catch (e) {
    setStatus("Logout failed: " + (e && e.message ? e.message : e), "err");
  }
});

envAllBtn.addEventListener("click", () => {
  selectedEnvironments = new Set();
  persistEnvFilter();
  syncEnvFilterUi();
  lastUiSnapshot = "";
  load({ silent: true });
});

productAllBtn.addEventListener("click", () => {
  selectedProducts = new Set();
  persistProductFilter();
  syncProductFilterUi();
  lastUiSnapshot = "";
  load({ silent: true });
});

document.addEventListener("click", (e) => {
  const t = e.target;
  if (!(t instanceof HTMLElement)) return;

  if (t.classList.contains("open-log-viewer")) {
    const host = t.getAttribute("data-host") || "";
    const service = t.getAttribute("data-service") || "";
    const key = t.getAttribute("data-key") || "";
    const u = new URL("/log-viewer", window.location.origin);
    u.searchParams.set("agent_id", host);
    u.searchParams.set("service_type", service);
    u.searchParams.set("instance_key", key);
    window.open(u.toString(), "_blank", "noopener");
    return;
  }

  const hostActBtn = t.closest(".open-host-activity-modal");
  if (hostActBtn) {
    const host = hostActBtn.getAttribute("data-host") || "";
    if (!host) return;
    openHostActivityModal(host);
    return;
  }

  if (t.classList.contains("edit-service")) {
    const host = t.getAttribute("data-host") || "";
    const service = t.getAttribute("data-service") || "";
    const key = t.getAttribute("data-key") || "";
    const product = t.getAttribute("data-product") || "";
    const client = t.getAttribute("data-client") || "";
    let links = [];
    const rawLinks = t.getAttribute("data-links") || "[]";
    try {
      links = JSON.parse(rawLinks);
    } catch (_) {
      links = [];
    }
    openEditServiceModal({ host, serviceType: service, instanceKey: key, product, client, links });
    return;
  }

  if (t.classList.contains("view-service-config")) {
    const service = t.getAttribute("data-service") || "";
    const key = t.getAttribute("data-key") || "";
    const installRoot = t.getAttribute("data-install-root") || "";
    let configRoots = [];
    let configFiles = [];
    let logTargets = [];
    let safeConfig = {};
    try { configRoots = JSON.parse(t.getAttribute("data-config-roots") || "[]"); } catch (_) { configRoots = []; }
    try { configFiles = JSON.parse(t.getAttribute("data-config-files") || "[]"); } catch (_) { configFiles = []; }
    try { logTargets = JSON.parse(t.getAttribute("data-log-targets") || "[]"); } catch (_) { logTargets = []; }
    try { safeConfig = JSON.parse(t.getAttribute("data-safe-config") || "{}"); } catch (_) { safeConfig = {}; }
    openConfigModal({
      serviceType: service,
      instanceKey: key,
      installRoot,
      configRoots,
      configFiles,
      logTargets,
      safeConfig,
    });
    return;
  }

  if (t.classList.contains("delete-service")) {
    const host = t.getAttribute("data-host") || "";
    const service = t.getAttribute("data-service") || "";
    const key = t.getAttribute("data-key") || "";
    const msg = "Delete dead service entry " + service + "(" + key + ") from host " + host + "?";
    if (!window.confirm(msg)) return;
    fetch(
      "/api/v1/agents/" +
        encodeURIComponent(host) +
        "/services?service_type=" +
        encodeURIComponent(service) +
        "&instance_key=" +
        encodeURIComponent(key),
      {
        method: "DELETE",
        credentials: "include",
      },
    )
      .then(async (res) => {
        if (!res.ok) {
          let err = {};
          try {
            err = await res.json();
          } catch (_) {
            err = {};
          }
          throw new Error((err && (err.error || err.message)) || ("HTTP " + res.status));
        }
        setStatus("Deleted dead service entry", "ok");
        lastUiSnapshot = "";
        return load({ silent: true });
      })
      .catch((err) => {
        setStatus("Delete failed: " + (err && err.message ? err.message : err), "err");
      });
  }

  const smokeBtn = t.closest(".queue-smoke-package-job");
  if (smokeBtn) {
    const host = smokeBtn.getAttribute("data-host") || "";
    if (!host) return;
    runSmokeHost = host;
    runSmokeHostPlatform = smokeBtn.getAttribute("data-commands-platform") || "";
    const osFamily = smokeBtn.getAttribute("data-os-family") || "";
    const lbl = document.getElementById("smokeJobHostLabel");
    if (lbl) {
      let hostLine = host;
      if (runSmokeHostPlatform || osFamily) {
        hostLine += " — ";
        if (runSmokeHostPlatform) hostLine += runSmokeHostPlatform;
        if (runSmokeHostPlatform && osFamily) hostLine += " / ";
        if (osFamily) hostLine += osFamily;
      }
      lbl.textContent = hostLine;
    }
    const out = document.getElementById("smokeJobResult");
    if (out) out.textContent = "Loading command catalog…";
    wireRunSmokeModalOnce();
    const modal = ensureRunSmokeModal();
    loadPackageJobCommandsForModal().then(() => {
      if (modal) modal.show();
    });
    return;
  }

  if (t.classList.contains("delete-host")) {
    const host = t.getAttribute("data-host") || "";
    if (!host) return;
    const msg = "Invalidate host entry " + host + "? If agent is running, it will be re-created on next heartbeat.";
    if (!window.confirm(msg)) return;
    fetch("/api/v1/agents/" + encodeURIComponent(host), {
      method: "DELETE",
      credentials: "include",
    })
      .then(async (res) => {
        if (!res.ok) {
          let err = {};
          try {
            err = await res.json();
          } catch (_) {
            err = {};
          }
          throw new Error((err && (err.error || err.message)) || ("HTTP " + res.status));
        }
        setStatus("Invalidated host entry", "ok");
        lastUiSnapshot = "";
        return load({ silent: true });
      })
      .catch((err) => {
        setStatus("Invalidate host failed: " + (err && err.message ? err.message : err), "err");
      });
  }
});

tabButtons.forEach((btn) =>
  btn.addEventListener("click", () => {
    const target = btn.getAttribute("data-view");
    tabButtons.forEach((b) => b.classList.toggle("active", b === btn));
    views.forEach((v) => v.classList.toggle("active", v.id === target));
  }),
);

wireEditModalOnce();
wireRunSmokeModalOnce();
wireHostActivityModalOnce();
load();
setInterval(() => {
  load({ silent: true });
}, 1000 * 15); //15 seconds poling time
