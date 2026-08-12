(function () {
  const API_BASE = "/v1/ui";
  const boot =
    typeof window.__AGENT_UI_BOOTSTRAP__ === "object" && window.__AGENT_UI_BOOTSTRAP__ !== null ? window.__AGENT_UI_BOOTSTRAP__ : {};
  const meta = document.getElementById("agentUiMeta");
  const root = document.getElementById("actionsRoot");
  const statusEl = document.getElementById("pollStatus");
  const btnRefresh = document.getElementById("btnRefresh");
  const autoPoll = document.getElementById("autoPoll");

  if (meta) {
    meta.textContent =
      "Agent id: " +
      (boot.agent_id || "(unknown)") +
      (boot.bearer_token ? " · API uses Bearer token (set AGENT_UI_BEARER_TOKEN on agent-service)" : " · API open on loopback (no Bearer)");
  }

  function authHeaders() {
    const h = { Accept: "application/json" };
    if (boot.bearer_token) h.Authorization = "Bearer " + boot.bearer_token;
    return h;
  }

  async function apiGet(path) {
    const res = await fetch(path, { credentials: "omit", headers: authHeaders() });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch (_) {
      data = { raw: text };
    }
    if (!res.ok) throw new Error(data.error || data.message || "HTTP " + res.status);
    return data;
  }

  async function apiPost(path, jsonBody) {
    const res = await fetch(path, {
      method: "POST",
      credentials: "omit",
      headers: { ...authHeaders(), "Content-Type": "application/json; charset=utf-8" },
      body: jsonBody != null ? JSON.stringify(jsonBody) : "{}",
    });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch (_) {
      data = { raw: text };
    }
    if (!res.ok) throw new Error(data.error || data.message || "HTTP " + res.status);
    return data;
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function formatUntil(iso) {
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return esc(iso);
      return esc(d.toLocaleString());
    } catch (_) {
      return esc(iso);
    }
  }

  function formatCountdown(seconds) {
    const s = Math.max(0, Number(seconds) || 0);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m + ":" + String(r).padStart(2, "0");
  }

  function formatCountdownFromIso(iso) {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return "—";
    return formatCountdown(Math.ceil((t - Date.now()) / 1000));
  }

  /** @type {ReturnType<typeof setInterval> | null} */
  let countdownTimer = null;

  function syncCountdownTimer() {
    const els = document.querySelectorAll(".ui-auto-accept-countdown, .ui-defer-countdown");
    if (!els.length) {
      if (countdownTimer) {
        clearInterval(countdownTimer);
        countdownTimer = null;
      }
      return;
    }
    els.forEach((el) => {
      const until = el.getAttribute("data-until");
      if (!until) return;
      const remaining = Math.max(0, Math.ceil((Date.parse(until) - Date.now()) / 1000));
      const strong = el.querySelector("strong");
      if (!strong) return;
      if (el.classList.contains("ui-defer-countdown")) {
        strong.textContent = remaining > 0 ? formatCountdown(remaining) : "any moment now";
        return;
      }
      const autoAccept = el.getAttribute("data-auto-accept") !== "0";
      strong.textContent = formatCountdown(remaining);
      if (remaining <= 0) strong.textContent = autoAccept ? "now…" : "expired";
    });
  }

  function ensureCountdownTimer() {
    if (countdownTimer) return;
    countdownTimer = setInterval(syncCountdownTimer, 1000);
  }

  async function refresh() {
    if (statusEl) statusEl.textContent = "Loading…";
    try {
      const data = await apiGet(API_BASE + "/pending-actions");
      const actions = Array.isArray(data.actions) ? data.actions : [];
      const queued = Array.isArray(data.queued_package_jobs) ? data.queued_package_jobs : [];
      const deferred = Array.isArray(data.deferred_package_jobs) ? data.deferred_package_jobs : [];
      const awaitingUi =
        data.awaiting_ui_count != null ? Number(data.awaiting_ui_count) : actions.length;
      const queuedCp =
        data.queued_control_plane_count != null ? Number(data.queued_control_plane_count) : queued.length;
      const totalBacklog =
        data.total_package_backlog != null
          ? Number(data.total_package_backlog)
          : awaitingUi + queuedCp;
      const snoozedUntil = data.queue_snoozed_until || null;
      const snoozeMin = data.queue_snoozed_minutes != null ? Number(data.queue_snoozed_minutes) : null;

      if (!root) return;

      const parts = [];

      if (totalBacklog > 0) {
        const summaryBits = [];
        if (awaitingUi > 0) summaryBits.push(esc(String(awaitingUi)) + " on this machine (needs Approve / Defer / Reject)");
        if (queuedCp > 0) {
          summaryBits.push(
            esc(String(queuedCp)) +
              " queued on control plane (agent runs one package job at a time — these start after the current approval)",
          );
        }
        const btnLabel = snoozedUntil ? "Extend queue snooze (10 min)" : "Postpone entire queue (10 min)";
        parts.push(
          '<div class="d-flex flex-wrap gap-2 mb-2 align-items-center">' +
            (awaitingUi > 0
              ? '<button type="button" class="btn btn-sm btn-outline-primary ui-postpone-queue" data-min="10">' +
                esc(btnLabel) +
                "</button>"
              : "") +
            '<span class="small text-muted">' +
            esc(String(totalBacklog)) +
            " package task(s) total · " +
            summaryBits.join(" · ") +
            "</span>" +
            "</div>",
        );
      }

      if (snoozedUntil && totalBacklog > 0) {
        parts.push(
          '<div class="alert alert-info py-2 small mb-2">' +
            "<strong>Entire queue snoozed.</strong> Nothing is resolved on the control plane. " +
            "Details are hidden until <strong>" +
            formatUntil(snoozedUntil) +
            "</strong>" +
            (snoozeMin != null && Number.isFinite(snoozeMin) ? " (~" + esc(String(snoozeMin)) + " min left)" : "") +
            ". <strong>" +
            esc(String(totalBacklog)) +
            "</strong> task(s) still in backlog afterward." +
            "</div>",
        );
      }

      if (snoozedUntil && totalBacklog > 0) {
        parts.push(
          '<p class="small text-muted mb-0">No task list while snoozed. Use <em>Extend queue snooze</em> if you need more time.</p>',
        );
      } else {
        if (actions.length) {
          parts.push('<div class="fw-semibold small mb-1">On this machine</div>');
          parts.push(
            actions
              .map((a) => {
                const id = esc(a.id);
                const summary = esc(a.summary || "").replace(/\n/g, "<br/>");
                const description = a.description ? esc(a.description) : "";
                const autoAccept = a.auto_accept_on_timeout !== false;
                const until = a.auto_accept_at || "";
                const countdownLabel = autoAccept ? "Auto-accept in" : "Expires in";
                const countdownHint = autoAccept
                  ? "If you do not respond, this task will run automatically."
                  : "If you do not respond, this task will fail on the control plane.";
                const canPrepare = a.can_prepare === true;
                const prepared = a.prepared === true;
                return (
                  '<div class="card mb-2">' +
                  '<div class="card-body py-2">' +
                  '<div class="fw-semibold">' +
                  esc(a.title || "Pending action") +
                  "</div>" +
                  (description
                    ? '<div class="small mb-2 mt-1" style="white-space:pre-wrap">' + description + "</div>"
                    : "") +
                  (until
                    ? '<div class="alert alert-warning py-2 small mb-2 ui-auto-accept-countdown" data-until="' +
                      esc(until) +
                      '" data-auto-accept="' +
                      (autoAccept ? "1" : "0") +
                      '">' +
                      esc(countdownLabel) +
                      ' <strong class="text-dark">' +
                      esc(formatCountdownFromIso(until)) +
                      "</strong><br/>" +
                      esc(countdownHint) +
                      "</div>"
                    : "") +
                  '<div class="small text-muted mb-1">id=' +
                  id +
                  " · job=" +
                  esc(a.job_id) +
                  (a.kind === "injecto_recipe" ? " · recipe" : "") +
                  (prepared ? " · prepared" : "") +
                  "</div>" +
                  '<div class="small mb-2 text-muted">' +
                  summary +
                  "</div>" +
                  '<div class="d-flex flex-wrap gap-1">' +
                  '<button type="button" class="btn btn-sm btn-success ui-approve" data-id="' +
                  id +
                  '">' +
                  (prepared ? "Approve &amp; run" : "Approve") +
                  "</button>" +
                  (canPrepare && !prepared
                    ? '<button type="button" class="btn btn-sm btn-outline-primary ui-prepare" data-id="' +
                      id +
                      '" title="Download only now; approve later to run">Prepare</button>'
                    : "") +
                  (!prepared
                    ? '<button type="button" class="btn btn-sm btn-outline-secondary ui-defer" data-id="' +
                      id +
                      '">Defer</button>'
                    : "") +
                  '<button type="button" class="btn btn-sm btn-outline-danger ui-reject" data-id="' +
                  id +
                  '">Reject</button>' +
                  "</div>" +
                  "</div></div>"
                );
              })
              .join(""),
          );
        }

        if (queued.length) {
          parts.push(
            '<div class="fw-semibold small mb-1 mt-3">Queued on control plane <span class="text-muted fw-normal">(read-only; not yet at approval step)</span></div>',
          );
          parts.push(
            queued
              .map((q) => {
                const jid = esc(q.job_id);
                return (
                  '<div class="card mb-2 border-secondary">' +
                  '<div class="card-body py-2">' +
                  '<div class="small text-muted mb-1">job=' +
                  jid +
                  (q.command_ref ? " · " + esc(q.command_ref) : "") +
                  "</div>" +
                  '<div class="small">package=' +
                  esc(q.package_key || "—") +
                  " · disruptive=" +
                  esc(String(Boolean(q.disruptive))) +
                  "</div>" +
                  "</div></div>"
                );
              })
              .join(""),
          );
        }

        if (deferred.length) {
          parts.push(
            '<div class="fw-semibold small mb-1 mt-3">Deferred <span class="text-muted fw-normal">(you postponed these — not sitting idle, just snoozed)</span></div>',
          );
          parts.push(
            deferred
              .map((d) => {
                const jid = esc(d.job_id);
                const until = d.retry_after || "";
                const deferCount = Number(d.defer_count) || 0;
                return (
                  '<div class="card mb-2 border-warning-subtle">' +
                  '<div class="card-body py-2">' +
                  '<div class="small text-muted mb-1">job=' +
                  jid +
                  (d.command_ref ? " · " + esc(d.command_ref) : "") +
                  (deferCount ? " · deferred " + esc(String(deferCount)) + "x" : "") +
                  "</div>" +
                  '<div class="small mb-2">package=' +
                  esc(d.package_key || "—") +
                  "</div>" +
                  (until
                    ? '<div class="small mb-2 ui-defer-countdown" data-until="' +
                      esc(until) +
                      '">Retrying in <strong>' +
                      esc(formatCountdownFromIso(until)) +
                      "</strong> (" +
                      formatUntil(until) +
                      ")</div>"
                    : "") +
                  '<div class="d-flex flex-wrap gap-1">' +
                  '<button type="button" class="btn btn-sm btn-outline-primary ui-run-now" data-id="' +
                  jid +
                  '">Run now</button>' +
                  "</div>" +
                  "</div></div>"
                );
              })
              .join(""),
          );
        }

        if (!totalBacklog && !deferred.length) {
          parts.push(
            '<p class="small text-muted mb-0">No pending package work. If you closed the window, the desktop launcher opens it again when new work requires a decision.</p>',
          );
        }
      }

      root.innerHTML = parts.join("");

      if (actions.length || deferred.length) ensureCountdownTimer();
      syncCountdownTimer();

      if (statusEl) {
        if (snoozedUntil && totalBacklog > 0) {
          statusEl.textContent = "OK · snoozed · " + totalBacklog + " in backlog";
        } else if (totalBacklog > 0) {
          statusEl.textContent = "OK · " + awaitingUi + " at UI · " + queuedCp + " queued on CP";
        } else {
          statusEl.textContent = "OK · 0 pending";
        }
      }
    } catch (e) {
      if (root) root.innerHTML = '<p class="text-danger small">' + esc(e.message || e) + "</p>";
      if (statusEl) statusEl.textContent = "Error";
    }
  }

  let timer = null;
  function startAuto() {
    if (timer) clearInterval(timer);
    timer = null;
    if (!autoPoll || !autoPoll.checked) return;
    timer = setInterval(() => {
      refresh().catch(() => {});
    }, 3000);
  }

  document.addEventListener("click", (ev) => {
    const t = ev.target;
    if (!(t instanceof HTMLElement)) return;

    const pqc = t.closest(".ui-postpone-queue");
    if (pqc) {
      const min = Math.max(1, Math.min(120, Number(pqc.getAttribute("data-min")) || 10));
      apiPost(API_BASE + "/postpone-queue", { minutes: min })
        .then(() => refresh())
        .catch((e) => {
          if (statusEl) statusEl.textContent = e.message || String(e);
        });
      return;
    }

    const rn = t.closest(".ui-run-now");
    if (rn) {
      const jobId = rn.getAttribute("data-id");
      if (!jobId) return;
      rn.setAttribute("disabled", "disabled");
      apiPost(API_BASE + "/jobs/" + encodeURIComponent(jobId) + "/run-now", {})
        .then(() => refresh())
        .catch((e) => {
          if (statusEl) statusEl.textContent = e.message || String(e);
          rn.removeAttribute("disabled");
        });
      return;
    }

    const ap = t.closest(".ui-approve");
    const pr = t.closest(".ui-prepare");
    const df = t.closest(".ui-defer");
    const rj = t.closest(".ui-reject");
    const row = ap || pr || df || rj;
    if (!row) return;
    const id = row.getAttribute("data-id");
    if (!id) return;
    if (rj) {
      if (!window.confirm("Reject this operation? The job will be marked user-rejected on the control plane.")) return;
      apiPost(API_BASE + "/actions/" + encodeURIComponent(id) + "/cancel", {})
        .then(() => refresh())
        .catch((e) => {
          if (statusEl) statusEl.textContent = e.message || String(e);
        });
      return;
    }
    if (pr) {
      row.setAttribute("disabled", "disabled");
      apiPost(API_BASE + "/actions/" + encodeURIComponent(id) + "/prepare", {})
        .then(() => refresh())
        .catch((e) => {
          if (statusEl) statusEl.textContent = e.message || String(e);
          row.removeAttribute("disabled");
        });
      return;
    }
    const verb = ap ? "approve" : "defer";
    apiPost(API_BASE + "/actions/" + encodeURIComponent(id) + "/" + verb, {})
      .then(() => refresh())
      .catch((e) => {
        if (statusEl) statusEl.textContent = e.message || String(e);
      });
  });

  if (btnRefresh) btnRefresh.addEventListener("click", () => refresh().catch(() => {}));
  if (autoPoll) autoPoll.addEventListener("change", startAuto);

  refresh().catch(() => {});
  startAuto();
})();
