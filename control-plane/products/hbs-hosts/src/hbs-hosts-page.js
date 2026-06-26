/**
 * Product WC entry — dev: http://localhost:5176/src/hbs-hosts-page.js
 * Registers custom element: vo-hbs-hosts
 */
const STYLES = `
  :host { display: block; color: #e8edf5; font-family: ui-sans-serif, system-ui, sans-serif; }
  .wrap { display: flex; flex-direction: column; gap: 12px; }
  .badge { font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; color: #94a3b8; }
  .title { font-size: 15px; font-weight: 600; margin: 0; }
  .meta { font-size: 12px; color: #94a3b8; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid rgba(255,255,255,0.08); }
  th { color: #94a3b8; font-weight: 500; font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; }
  tr:hover td { background: rgba(255,255,255,0.03); }
  .status { font-family: ui-monospace, monospace; font-size: 10px; text-transform: uppercase; }
  .status-live { color: #4ade80; }
  .status-dead { color: #f87171; }
  .status-missing { color: #fbbf24; }
  .err { color: #f87171; font-size: 13px; }
  .empty { color: #64748b; font-size: 13px; padding: 12px 0; }
`;

function parseScope(raw) {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return {};
  }
}

function hostMatchesScope(host, scope) {
  const products = Array.isArray(scope.products) ? scope.products : ["*"];
  if (products.includes("*")) return true;
  const hostProducts = Array.isArray(host.products) ? host.products : [];
  return hostProducts.some((p) => products.includes(p));
}

function statusClass(status) {
  const s = String(status || "").toLowerCase();
  if (s === "live") return "status-live";
  if (s === "dead") return "status-dead";
  if (s === "missing") return "status-missing";
  return "";
}

function formatMem(metrics) {
  const m = metrics && metrics.memory;
  if (!m || m.used_bytes == null) return "—";
  const mb = m.used_bytes / (1024 * 1024);
  return `${mb.toFixed(0)} MB`;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function scriptLabel() {
  try {
    if (typeof import.meta !== "undefined" && import.meta.url) {
      return import.meta.url;
    }
  } catch {
    // ignore
  }
  const current = document.currentScript;
  return current && current.src ? current.src : "(bundled)";
}

export const HBS_HOSTS_ELEMENT = "vo-hbs-hosts";

class VoHbsHosts extends HTMLElement {
  constructor() {
    super();
    this._shadow = this.attachShadow({ mode: "open" });
  }

  connectedCallback() {
    this._renderLoading();
    this._load();
  }

  _renderLoading() {
    this._shadow.innerHTML = `<style>${STYLES}</style><div class="wrap"><div class="meta">Loading HBS hosts…</div></div>`;
  }

  async _load() {
    const scope = parseScope(this.getAttribute("scope"));
    const apiBase = this.getAttribute("api-base") || "";
    try {
      const res = await fetch(`${apiBase}/api/v1/hosts`, { credentials: "include" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const data = await res.json();
      const all = Array.isArray(data.hosts) ? data.hosts : [];
      const hosts = all.filter((h) => hostMatchesScope(h, scope));
      this._render(hosts, scope, all.length, apiBase);
    } catch (err) {
      this._shadow.innerHTML = `<style>${STYLES}</style><div class="err">${String(err.message || err)}</div>`;
    }
  }

  _render(hosts, scope, totalCount, apiBase) {
    const scopeLabel = (scope.products || ["*"]).join(", ");
    const dataOrigin = apiBase || window.location.origin;
    const rows =
      hosts.length === 0
        ? `<tr><td colspan="5" class="empty">No hosts in scope (${scopeLabel})</td></tr>`
        : hosts
            .map((h) => {
              const name = h.display_hostname || h.agent_id;
              const st = h.agent_status || "unknown";
              const cpu = h.metrics && h.metrics.cpu_percent != null ? `${h.metrics.cpu_percent}%` : "—";
              const products = (h.products || []).join(", ") || "—";
              return `<tr>
                <td><span class="status ${statusClass(st)}">${st}</span></td>
                <td>${escapeHtml(name)}</td>
                <td>${escapeHtml(h.agent_id)}</td>
                <td>${cpu} · ${formatMem(h.metrics)}</td>
                <td>${escapeHtml(products)}</td>
              </tr>`;
            })
            .join("");

    this._shadow.innerHTML = `
      <style>${STYLES}</style>
      <div class="wrap">
        <div>
          <div class="badge">Product WC · ${HBS_HOSTS_ELEMENT}</div>
          <h2 class="title">HBS Hosts (pilot)</h2>
          <div class="meta">Scope products: ${escapeHtml(scopeLabel)} · showing ${hosts.length} of ${totalCount} hosts</div>
          <div class="meta">Data: ${escapeHtml(dataOrigin)}/api/v1/hosts · WC script: ${escapeHtml(scriptLabel())}</div>
        </div>
        <table>
          <thead>
            <tr>
              <th>Status</th>
              <th>Host</th>
              <th>Agent ID</th>
              <th>Metrics</th>
              <th>Products</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }
}

if (!customElements.get(HBS_HOSTS_ELEMENT)) {
  customElements.define(HBS_HOSTS_ELEMENT, VoHbsHosts);
}
