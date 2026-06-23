(function () {
  const qp = new URLSearchParams(location.search);
  const agentId = String(qp.get("agent_id") || "").trim();
  const ctxLabel = document.getElementById("ctxLabel");
  const typeSel = document.getElementById("typeSel");
  const modeSel = document.getElementById("modeSel");
  const linesInp = document.getElementById("linesInp");
  const btnLoad = document.getElementById("btnLoad");
  const autoRefreshToggle = document.getElementById("autoRefreshToggle");
  const statusLabel = document.getElementById("statusLabel");
  const logBody = document.getElementById("logBody");

  const autoRefreshMs = 15000;
  let timer = null;
  let labelTimer = null;
  let startedAt = 0;
  let loading = false;

  ctxLabel.textContent = agentId ? `agent_id=${agentId}` : "agent_id is not set (required for host_events)";

  async function fetchJson(url) {
    const res = await fetch(url, { credentials: "include" });
    let payload = {};
    try {
      payload = await res.json();
    } catch {
      payload = {};
    }
    if (!res.ok) {
      throw new Error(payload.error || payload.message || ("HTTP " + res.status));
    }
    return payload;
  }

  async function load() {
    if (loading) return;
    loading = true;
    btnLoad.disabled = true;
    try {
      const type = String(typeSel.value || "file_upload");
      const mode = String(modeSel.value || "tail");
      const lines = Math.max(1, Math.min(10000, Number(linesInp.value || 200)));
      if (type === "host_events" && !agentId) {
        logBody.textContent = "agent_id query is required for host_events type.";
        return;
      }
      const qs = new URLSearchParams({
        type,
        mode,
        lines: String(lines),
        format: "json",
      });
      if (agentId) qs.set("agent_id", agentId);
      const payload = await fetchJson("/api/v1/log-text?" + qs.toString());
      logBody.textContent = String(payload.content || "");
    } catch (e) {
      logBody.textContent = "Load failed: " + (e && e.message ? e.message : e);
    } finally {
      loading = false;
      btnLoad.disabled = false;
    }
  }

  function stopAuto() {
    if (timer) clearInterval(timer);
    if (labelTimer) clearInterval(labelTimer);
    timer = null;
    labelTimer = null;
    statusLabel.textContent = "off";
  }

  function startAuto() {
    stopAuto();
    startedAt = Date.now();
    timer = setInterval(async () => {
      startedAt = Date.now();
      await load();
    }, autoRefreshMs);
    labelTimer = setInterval(() => {
      const sec = Math.max(0, Math.ceil((autoRefreshMs - (Date.now() - startedAt)) / 1000));
      statusLabel.textContent = "next in " + sec + "s";
    }, 250);
  }

  btnLoad.addEventListener("click", () => {
    load().catch(() => {});
  });
  typeSel.addEventListener("change", () => {
    if (typeSel.value === "host_events" && !agentId) {
      statusLabel.textContent = "host_events requires agent_id";
    } else {
      statusLabel.textContent = "";
    }
  });
  autoRefreshToggle.addEventListener("change", () => {
    if (autoRefreshToggle.checked) startAuto();
    else stopAuto();
  });
  load().catch(() => {});
})();

