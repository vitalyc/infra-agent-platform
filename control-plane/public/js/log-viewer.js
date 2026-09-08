(function () {
  const qp = new URLSearchParams(location.search);
  const agentId = qp.get("agent_id") || "";
  const serviceType = qp.get("service_type") || "";
  const instanceKey = qp.get("instance_key") || "";
  const ctxLabel = document.getElementById("ctxLabel");
  ctxLabel.textContent =
    "agent_id=" + agentId + " | service_type=" + serviceType + " | instance_key=" + instanceKey;

  let selectedFile = "";
  const fileListEl = document.getElementById("fileList");
  const logBody = document.getElementById("logBody");
  const errBox = document.getElementById("errBox");
  const viewerLayout = document.getElementById("viewerLayout");
  const filePanelCol = document.getElementById("filePanelCol");
  const layoutSplitter = document.getElementById("layoutSplitter");
  const btnToggleFiles = document.getElementById("btnToggleFiles");
  const fileFilterInput = document.getElementById("fileFilterInput");
  const btnTodayFileFilter = document.getElementById("btnTodayFileFilter");
  const btnClearFileFilter = document.getElementById("btnClearFileFilter");
  const autoRefreshToggle = document.getElementById("autoRefreshToggle");
  const autoRefreshLabel = document.getElementById("autoRefreshLabel");
  const btnLoad = document.getElementById("btnLoad");
  const loadStatusLabel = document.getElementById("loadStatusLabel");

  const autoRefreshIntervalMs = 30000;
  let autoRefreshEnabled = false;
  let autoRefreshStartedAt = 0;
  let autoRefreshTickTimer = null;
  let autoRefreshLabelTimer = null;
  let isLoadingContent = false;
  let loadingFileName = "";
  let splitter = null;
  let allFiles = [];

  function applyDynamicHeights() {
    const bottomPad = 10;
    const minHeight = 180;
    const logTop = logBody.getBoundingClientRect().top;
    const listTop = fileListEl.getBoundingClientRect().top;
    const logHeight = Math.max(minHeight, Math.floor(window.innerHeight - logTop - bottomPad));
    const listHeight = Math.max(minHeight, Math.floor(window.innerHeight - listTop - bottomPad));
    logBody.style.height = logHeight + "px";
    fileListEl.style.height = listHeight + "px";
  }

  function normalizePathLike(v) {
    return String(v || "")
      .trim()
      .replace(/\\/g, "/")
      .replace(/\/+$/g, "")
      .toLowerCase();
  }

  function formatTagsInline(tags) {
    if (!tags || typeof tags !== "object") return "";
    const entries = Object.entries(tags).filter(([k]) => k);
    if (!entries.length) return "";
    return entries.map(([k, v]) => String(k) + "=" + String(v)).join(", ");
  }

  async function enrichContextLabel() {
    try {
      const res = await fetch("/api/v1/services/list", { credentials: "include" });
      if (!res.ok) return;
      let payload = {};
      try {
        payload = await res.json();
      } catch (_) {
        payload = {};
      }
      const services = Array.isArray(payload.services) ? payload.services : [];
      const match = services.find((s) => {
        return (
          String(s.host || "") === agentId &&
          String(s.service || "") === serviceType &&
          String(s.instance_key || "") === instanceKey
        );
      });
      if (!match) return;

      const parts = [
        "agent_id=" + agentId,
        "service_type=" + serviceType,
        "instance_key=" + instanceKey,
      ];

      if (match.pid != null && String(match.pid) !== "") {
        parts.push("pid=" + String(match.pid));
      }

      const tagsText = formatTagsInline(match.tags);
      if (tagsText) {
        parts.push("tags=" + tagsText);
      }

      const installRoot = match.install_root || "";
      if (installRoot && normalizePathLike(installRoot) !== normalizePathLike(instanceKey)) {
        parts.push("install_root=" + String(installRoot));
      }

      ctxLabel.textContent = parts.join(" | ");
    } catch (_) {
      // keep base context label if enrichment fails
    }
  }

  function showErr(msg) {
    if (!msg) {
      errBox.classList.add("d-none");
      errBox.textContent = "";
      return;
    }
    errBox.textContent = msg;
    errBox.classList.remove("d-none");
  }

  function clearActive() {
    fileListEl.querySelectorAll(".log-file-item").forEach((b) => {
      b.classList.remove("active");
    });
    fileListEl.querySelectorAll(".log-file-row").forEach((r) => {
      r.classList.remove("active");
    });
  }

  function getFileFilterQuery() {
    return String(fileFilterInput.value || "").trim().toLowerCase();
  }

  function updateFileFilterUi() {
    const hasFilter = getFileFilterQuery().length > 0;
    btnClearFileFilter.classList.toggle("d-none", !hasFilter);
  }

  function formatTodayYmdLocal() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function updateLoadingIndicators() {
    fileListEl.querySelectorAll(".log-file-row").forEach((row) => {
      const rowFile = row.dataset.file || "";
      row.classList.toggle("loading", !!loadingFileName && rowFile === loadingFileName);
      const icon = row.querySelector(".log-file-loading-icon");
      if (icon) icon.classList.toggle("d-none", !(loadingFileName && rowFile === loadingFileName));
    });
    const isLoading = !!loadingFileName;
    btnLoad.disabled = isLoading;
    loadStatusLabel.classList.toggle("d-none", !isLoading);
  }

  function setSelectedFile(fileName) {
    selectedFile = fileName || "";
  }

  function setFilePanelCollapsed(collapsed) {
    const isCollapsed = !!collapsed;
    viewerLayout.classList.toggle("files-collapsed", isCollapsed);
    if (splitter) splitter.setEnabled(!isCollapsed);
    const icon = btnToggleFiles.querySelector("i");
    if (icon) {
      icon.classList.remove("fa-expand", "fa-compress");
      icon.classList.add(isCollapsed ? "fa-compress" : "fa-expand");
    }
    btnToggleFiles.setAttribute("title", isCollapsed ? "Restore width" : "Full width");
  }

  function updateAutoRefreshLabel(remainingMs) {
    if (!autoRefreshEnabled) {
      autoRefreshLabel.textContent = "off";
      return;
    }
    const sec = Math.max(0, Math.ceil(remainingMs / 1000));
    autoRefreshLabel.textContent = "next in " + sec + "s";
  }

  function stopAutoRefreshTimers() {
    if (autoRefreshTickTimer) clearInterval(autoRefreshTickTimer);
    if (autoRefreshLabelTimer) clearInterval(autoRefreshLabelTimer);
    autoRefreshTickTimer = null;
    autoRefreshLabelTimer = null;
  }

  function startAutoRefresh() {
    stopAutoRefreshTimers();
    autoRefreshEnabled = true;
    autoRefreshStartedAt = Date.now();
    updateAutoRefreshLabel(autoRefreshIntervalMs);
    autoRefreshTickTimer = setInterval(async () => {
      autoRefreshStartedAt = Date.now();
      if (selectedFile) await loadLogContent();
    }, autoRefreshIntervalMs);
    autoRefreshLabelTimer = setInterval(() => {
      const elapsed = Date.now() - autoRefreshStartedAt;
      updateAutoRefreshLabel(autoRefreshIntervalMs - elapsed);
    }, 250);
  }

  function stopAutoRefresh() {
    autoRefreshEnabled = false;
    stopAutoRefreshTimers();
    updateAutoRefreshLabel(0);
  }

  function buildLogsUrl(fileName, mode, lines, format) {
    const q = new URLSearchParams({
      service_type: serviceType,
      instance_key: instanceKey,
      file: fileName,
      mode: mode || "full",
      lines: String(lines || 200),
      format: format || "json",
      max_bytes: "1048576",
      _ts: String(Date.now()),
    });
    return "/api/v1/agents/" + encodeURIComponent(agentId) + "/services/logs?" + q;
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return "? B";
    if (n < 1024) return n + " B";
    const kb = n / 1024;
    if (kb < 1024) return kb.toFixed(kb >= 100 ? 0 : 1) + " KB";
    const mb = kb / 1024;
    if (mb < 1024) return mb.toFixed(mb >= 100 ? 0 : 1) + " MB";
    const gb = mb / 1024;
    return gb.toFixed(gb >= 100 ? 0 : 1) + " GB";
  }

  async function downloadLogFile(fileName) {
    showErr("");
    const url = buildLogsUrl(fileName, "full", 5000, "text");
    const res = await fetch(url, { credentials: "include", cache: "no-store" });
    if (!res.ok) {
      let errMsg = "HTTP " + res.status;
      try {
        const j = await res.json();
        errMsg = j.error || j.message || errMsg;
      } catch (_) {
        // keep default http message when body is not json
      }
      showErr("Download failed: " + errMsg);
      return;
    }

    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = fileName || "log.txt";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(objectUrl);
  }

  function fileId(f) {
    return (f && (f.rel_path || f.basename)) || "";
  }

  function fileLabel(f) {
    return fileId(f) || "?";
  }

  function renderFileList(files, meta) {
    const q = getFileFilterQuery();
    const filtered = q
      ? (files || []).filter((f) => fileId(f).toLowerCase().includes(q) || String(f.basename || "").toLowerCase().includes(q))
      : (files || []);
    fileListEl.innerHTML = "";
    const j = meta || {};
    if (q && files.length > 0 && filtered.length === 0) {
      const emptyFiltered = document.createElement("div");
      emptyFiltered.className = "small text-muted p-2";
      emptyFiltered.textContent = "No files match filter: " + q;
      fileListEl.appendChild(emptyFiltered);
      return;
    }
    const filesToRender = filtered;
    const filesRaw = files || [];
    if (!filesToRender.length && !filesRaw.length) {
      const empty = document.createElement("div");
      empty.className = "small text-muted p-2";
      const parts = [
        "No log objects under this S3 prefix yet.",
        j.prefix ? "Listed prefix: " + j.prefix : "",
        j.bucket ? "Bucket: " + j.bucket : "",
        j.instance_key_hash ? "instance_key hash: " + j.instance_key_hash : "",
        j.empty_hint || "",
      ].filter(Boolean);
      parts.forEach((p) => {
        const line = document.createElement("div");
        line.className = "mb-1";
        line.textContent = p;
        empty.appendChild(line);
      });
      fileListEl.appendChild(empty);
      return;
    }
    filesToRender.forEach((f) => {
      const id = fileId(f);
      const label = fileLabel(f);
      const basename = f.basename || "";
      const row = document.createElement("div");
      row.className = "list-group-item log-file-row d-flex align-items-center justify-content-between gap-2";
      row.dataset.file = id;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm btn-link p-0 log-file-item text-start flex-grow-1";
      btn.dataset.file = id;
      btn.textContent = label + " (" + formatBytes(f.size) + ")";
      if (id === selectedFile) {
        btn.classList.add("active");
        row.classList.add("active");
      }
      btn.addEventListener("click", () => {
        clearActive();
        btn.classList.add("active");
        row.classList.add("active");
        setSelectedFile(btn.dataset.file || "");
      });
      btn.addEventListener("dblclick", async () => {
        clearActive();
        btn.classList.add("active");
        row.classList.add("active");
        setSelectedFile(btn.dataset.file || "");
        await loadLogContent();
      });

      const dl = document.createElement("a");
      dl.className = "btn btn-sm btn-outline-secondary log-download-btn";
      dl.href = "#";
      dl.setAttribute("download", basename || "log.txt");
      dl.setAttribute("title", "Download log file");
      dl.setAttribute("aria-label", "Download " + (label || "log file"));
      dl.innerHTML = "<i class='fa-solid fa-download' aria-hidden='true'></i>";
      dl.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        await downloadLogFile(id);
      });

      const loadingIcon = document.createElement("span");
      loadingIcon.className = "log-file-loading-icon d-none";
      loadingIcon.innerHTML = "<i class='fa-solid fa-spinner fa-spin' aria-hidden='true'></i>";

      row.appendChild(btn);
      row.appendChild(loadingIcon);
      row.appendChild(dl);
      fileListEl.appendChild(row);
    });
    updateLoadingIndicators();
  }

  async function loadFileList() {
    showErr("");
    if (!agentId || !serviceType || !instanceKey) {
      showErr("Missing URL query: agent_id, service_type, instance_key");
      return;
    }
    const url =
      "/api/v1/agents/" +
      encodeURIComponent(agentId) +
      "/services/log-files?" +
      new URLSearchParams({ service_type: serviceType, instance_key: instanceKey, _ts: String(Date.now()) });
    const res = await fetch(url, { credentials: "include", cache: "no-store" });
    let j = {};
    try {
      j = await res.json();
    } catch (_) {
      j = {};
    }
    if (!res.ok) {
      showErr(j.error || j.message || ("HTTP " + res.status));
      fileListEl.innerHTML = "";
      return;
    }
    const files = j.files || [];
    allFiles = files;
    renderFileList(allFiles, j);
  }

  async function loadLogContent() {
    if (isLoadingContent) return;
    isLoadingContent = true;
    loadingFileName = selectedFile || "";
    updateLoadingIndicators();
    try {
      showErr("");
      if (!selectedFile) {
        showErr("Select a log file first.");
        return;
      }
      const mode = document.getElementById("modeSel").value || "tail";
      const lines = document.getElementById("linesInp").value || "200";
      const url = buildLogsUrl(selectedFile, mode, lines, "json");
      const res = await fetch(url, { credentials: "include", cache: "no-store" });
      let j = {};
      try {
        j = await res.json();
      } catch (_) {
        j = {};
      }
      if (!res.ok) {
        logBody.textContent = JSON.stringify(j, null, 2);
        showErr(j.error || ("HTTP " + res.status));
        return;
      }
      logBody.textContent = j.content != null ? j.content : JSON.stringify(j, null, 2);
    } finally {
      isLoadingContent = false;
      loadingFileName = "";
      updateLoadingIndicators();
    }
  }

  document.getElementById("btnRefreshFiles").addEventListener("click", loadFileList);
  fileFilterInput.addEventListener("input", () => {
    updateFileFilterUi();
    renderFileList(allFiles, {});
  });
  btnClearFileFilter.addEventListener("click", () => {
    fileFilterInput.value = "";
    updateFileFilterUi();
    renderFileList(allFiles, {});
    fileFilterInput.focus();
  });
  btnTodayFileFilter.addEventListener("click", () => {
    fileFilterInput.value = formatTodayYmdLocal();
    updateFileFilterUi();
    renderFileList(allFiles, {});
    fileFilterInput.focus();
  });
  btnLoad.addEventListener("click", loadLogContent);
  btnToggleFiles.addEventListener("click", () => {
    const isCollapsed = viewerLayout.classList.contains("files-collapsed");
    setFilePanelCollapsed(!isCollapsed);
    setTimeout(applyDynamicHeights, 0);
  });
  autoRefreshToggle.addEventListener("change", () => {
    autoRefreshToggle.setAttribute("aria-checked", autoRefreshToggle.checked ? "true" : "false");
    if (autoRefreshToggle.checked) startAutoRefresh();
    else stopAutoRefresh();
  });
  if (globalThis.UISplitter) {
    splitter = new globalThis.UISplitter({
      container: viewerLayout,
      leftPane: filePanelCol,
      splitter: layoutSplitter,
      storageKey: "control-plane-log-viewer-split",
      minLeftPx: 240,
      maxLeftPercent: 60,
      draggingClass: "splitter-dragging",
    });
    splitter.init();
  }
  setFilePanelCollapsed(false);
  updateFileFilterUi();
  autoRefreshToggle.setAttribute("aria-checked", "false");
  stopAutoRefresh();
  window.addEventListener("resize", applyDynamicHeights);
  applyDynamicHeights();
  enrichContextLabel();
  loadFileList();
})();
