/**
 * Product WC entry — served at /js/s3-files-page.js
 * Registers custom element: vo-s3-files
 */
const STYLES = `
  :host {
    display: block;
    color: var(--foreground, #dce4f5);
    font-family: var(--font-sans, ui-sans-serif, system-ui, sans-serif);
    min-height: 100vh;
    background: var(--background, #070a10);
    color-scheme: inherit;
  }
  :host([embedded]) { min-height: 0; background: transparent; }
  .wrap { display: flex; flex-direction: column; min-height: 100vh; }
  :host([embedded]) .wrap { min-height: 0; }
  header {
    display: flex;
    align-items: flex-end;
    gap: 12px;
    padding: 14px 20px;
    border-bottom: 1px solid var(--border, rgba(255,255,255,0.08));
    background: var(--sidebar, #060810);
  }
  :host([embedded]) header { background: transparent; padding: 12px 16px 10px; }
  .bucket-pick { display: flex; flex-direction: column; gap: 6px; min-width: 240px; }
  .bucket-pick label {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted-foreground, #6b7e9e);
  }
  .locked-uri {
    font-size: 13px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    color: var(--muted-foreground, #94a3b8);
  }
  .spacer { flex: 1; }
  .user { font-size: 12px; color: var(--muted-foreground, #6b7e9e); }
  .pill {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid var(--border, rgba(255,255,255,0.12));
    color: var(--accent-foreground, #93c5fd);
  }
  .pill.admin { color: #b45309; border-color: rgba(180,83,9,0.35); }
  :host-context(html.dark) .pill.admin { color: #fbbf24; border-color: rgba(251,191,36,0.35); }
  button {
    font: inherit;
    cursor: pointer;
    border: 1px solid var(--border, rgba(255,255,255,0.12));
    background: var(--accent, #1a2d4f);
    color: var(--accent-foreground, #dce4f5);
    border-radius: var(--radius, 6px);
    padding: 6px 12px;
  }
  button.primary {
    background: var(--primary, #3b82f6);
    border-color: var(--primary, #3b82f6);
    color: var(--primary-foreground, #fff);
  }
  button.danger {
    background: transparent;
    border-color: color-mix(in srgb, var(--destructive, #ef4444) 40%, transparent);
    color: var(--destructive, #ef4444);
  }
  button.ghost { background: transparent; color: var(--foreground, #dce4f5); }
  button:disabled { opacity: 0.45; cursor: not-allowed; }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    padding: 12px 20px;
    border-bottom: 1px solid var(--border, rgba(255,255,255,0.06));
  }
  .crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; font-size: 13px; }
  .crumbs a { color: var(--accent-foreground, #93c5fd); cursor: pointer; text-decoration: none; }
  .crumbs a:hover { text-decoration: underline; }
  .crumbs .sep { color: var(--muted-foreground, #64748b); }
  .drop {
    margin: 12px 20px 0;
    padding: 18px;
    border: 1px dashed color-mix(in srgb, var(--primary, #3b82f6) 45%, transparent);
    border-radius: 8px;
    text-align: center;
    color: var(--muted-foreground, #94a3b8);
    font-size: 13px;
    display: none;
  }
  .drop.visible { display: block; }
  .drop.active {
    background: color-mix(in srgb, var(--primary, #3b82f6) 12%, transparent);
    border-color: var(--primary, #3b82f6);
    color: var(--foreground, #dce4f5);
  }
  table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; }
  th, td {
    text-align: left;
    padding: 9px 12px;
    vertical-align: middle;
    border-bottom: 1px solid var(--border, rgba(255,255,255,0.06));
  }
  th {
    color: var(--muted-foreground, #94a3b8);
    font-weight: 500;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  tr:hover td { background: color-mix(in srgb, var(--foreground, #fff) 4%, transparent); }
  tr.clickable { cursor: pointer; }
  .name { display: flex; align-items: center; gap: 8px; }
  .ico { width: 16px; color: var(--muted-foreground, #64748b); }
  .ico.folder { color: var(--accent-foreground, #93c5fd); }
  .actions { display: flex; gap: 6px; justify-content: flex-end; }
  .err { color: var(--destructive, #f87171); padding: 16px 20px; }
  .empty { color: var(--muted-foreground, #64748b); padding: 24px 20px; }
  .status { padding: 8px 20px; font-size: 12px; color: var(--muted-foreground, #94a3b8); }
  .progress { height: 0; overflow: hidden; }
  .progress.active { height: 3px; background: var(--accent, #1a2d4f); }
  .progress > span { display: block; height: 100%; background: var(--primary, #3b82f6); width: 0; }
  select {
    font: inherit;
    background: var(--input-background, var(--muted, #1a2d4f));
    color: var(--foreground, #dce4f5);
    border: 1px solid var(--input, var(--border, rgba(255,255,255,0.12)));
    border-radius: var(--radius, 6px);
    padding: 6px 10px;
    width: 100%;
    min-width: 240px;
  }
  select option, select optgroup {
    background: var(--popover, #0c1119);
    color: var(--popover-foreground, var(--foreground, #dce4f5));
  }
  :host([embedded]) .standalone { display: none; }
  dialog {
    border: 1px solid var(--border, rgba(255,255,255,0.12));
    background: var(--card, #0c1119);
    color: var(--card-foreground, var(--foreground, #dce4f5));
    border-radius: 8px;
    padding: 18px;
    min-width: 320px;
  }
  dialog::backdrop { background: rgba(0,0,0,0.45); }
  dialog h3 { margin: 0 0 8px; font-size: 14px; }
  dialog p { margin: 0 0 14px; color: var(--muted-foreground, #94a3b8); font-size: 13px; }
  dialog input {
    font: inherit;
    width: 100%;
    background: var(--input-background, rgba(255,255,255,0.04));
    border: 1px solid var(--input, var(--border, rgba(255,255,255,0.12)));
    color: var(--foreground, #dce4f5);
    border-radius: var(--radius, 6px);
    padding: 8px 10px;
    margin-bottom: 14px;
  }
  dialog .row { display: flex; gap: 8px; justify-content: flex-end; }
  .hidden-input { display: none; }
`;

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return "—";
  if (v < 1024) return `${v} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let x = v / 1024;
  let i = 0;
  while (x >= 1024 && i < units.length - 1) {
    x /= 1024;
    i += 1;
  }
  return `${x.toFixed(x >= 10 ? 0 : 1)} ${units[i]}`;
}

function formatTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString();
}

function joinPrefix(prefix, name) {
  const p = String(prefix || "");
  const n = String(name || "").replace(/^\/+/, "");
  return p ? `${p}${n}` : n;
}

export const S3_FILES_ELEMENT = "vo-s3-files";

class VoS3Files extends HTMLElement {
  constructor() {
    super();
    this._shadow = this.attachShadow({ mode: "open" });
    this._prefix = "";
    this._root = "";
    this._roots = [];
    this._session = null;
    this._listing = null;
    this._listingError = "";
    this._loadGen = 0;
  }

  connectedCallback() {
    this._apiBase = this.getAttribute("api-base") || "";
    this._embedded = this.hasAttribute("embedded");
    this._lockRoot = this.hasAttribute("lock-root");
    this._preferredRoot = String(this.getAttribute("root") || "").trim();
    this._renderShell("Loading…");
    this._boot();
  }

  _goLogin() {
    if (this._embedded) throw new Error("Not authenticated");
    window.location.href = "/login";
  }

  _qs(extra = {}) {
    const q = new URLSearchParams();
    if (this._root) q.set("root", this._root);
    for (const [k, v] of Object.entries(extra)) {
      if (v == null || v === "") continue;
      q.set(k, v);
    }
    return q;
  }

  _currentRoot() {
    return (this._roots || []).find((r) => r.id === this._root) || null;
  }

  async _boot() {
    try {
      const res = await fetch(`${this._apiBase}/auth/me`, { credentials: "include" });
      if (res.status === 401) {
        this._goLogin();
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this._session = await res.json();
      const rootsRes = await fetch(`${this._apiBase}/api/v1/files/roots`, { credentials: "include" });
      if (rootsRes.status === 401) {
        this._goLogin();
        return;
      }
      if (!rootsRes.ok) {
        const body = await rootsRes.json().catch(() => ({}));
        throw new Error(body.error || body.message || `HTTP ${rootsRes.status}`);
      }
      const rootsBody = await rootsRes.json();
      this._roots = Array.isArray(rootsBody.roots) ? rootsBody.roots : [];
      if (!this._roots.length) throw new Error("No S3 buckets configured");
      if (this._preferredRoot) {
        if (!this._roots.some((r) => r.id === this._preferredRoot)) {
          throw new Error(`S3 root "${this._preferredRoot}" is not configured`);
        }
        this._root = this._preferredRoot;
      } else {
        this._root = rootsBody.default_root || (this._roots[0] && this._roots[0].id) || "";
      }
      await this._load();
    } catch (err) {
      this._renderFatal(err);
    }
  }

  _beginLoad() {
    this._listingError = "";
    this._shadow.querySelector("[data-listing-error]")?.remove();
    this._setStatus("Loading…");
  }

  async _load() {
    const gen = ++this._loadGen;
    this._beginLoad();
    try {
      const res = await fetch(`${this._apiBase}/api/v1/files?${this._qs({ prefix: this._prefix })}`, {
        credentials: "include",
      });
      if (gen !== this._loadGen) return;
      if (res.status === 401) {
        this._goLogin();
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || body.message || `HTTP ${res.status}`);
      }
      const listing = await res.json();
      if (gen !== this._loadGen) return;
      this._listing = listing;
      this._listingError = "";
      this._render();
    } catch (err) {
      if (gen !== this._loadGen) return;
      this._showListingError(err);
    }
  }

  _showListingError(err) {
    const message = err && err.message ? err.message : String(err || "Request failed");
    this._listing = { prefixes: [], objects: [] };
    this._listingError = message;
    if (!this._roots || !this._roots.length) {
      this._renderFatal(message);
      return;
    }
    try {
      this._render();
    } catch {
      this._renderFatal(message);
    }
  }

  _isAdmin() {
    if (this._listing && this._listing.capabilities) {
      return Boolean(this._listing.capabilities.upload || this._listing.capabilities.delete);
    }
    if (this._session && this._session.capabilities) {
      return Boolean(this._session.capabilities.upload || this._session.capabilities.delete);
    }
    if (this._session && this._session.is_admin) return true;
    const groups = (this._session && this._session.user && this._session.user.groups) || [];
    return groups.some((g) => ["admin", "infra-admin"].includes(String(g).toLowerCase()));
  }

  _renderShell(msg) {
    this._shadow.innerHTML = `<style>${STYLES}</style><div class="wrap"><div class="status">${escapeHtml(msg)}</div></div>`;
  }

  _renderFatal(err) {
    const message = err && err.message ? err.message : String(err || "Request failed");
    this._shadow.innerHTML = `<style>${STYLES}</style><div class="err">${escapeHtml(message)}</div>`;
  }

  _crumbs() {
    const root = this._currentRoot();
    const rootName = (root && root.label) || "bucket";
    const parts = this._prefix ? this._prefix.replace(/\/+$/, "").split("/") : [];
    let acc = "";
    const links = [`<a data-prefix="">${escapeHtml(rootName)}</a>`];
    for (const part of parts) {
      acc += `${part}/`;
      links.push(`<span class="sep">/</span><a data-prefix="${escapeHtml(acc)}">${escapeHtml(part)}</a>`);
    }
    return links.join("");
  }

  _render() {
    const admin = this._isAdmin();
    const listing = this._listing || { prefixes: [], objects: [] };
    const user = (this._session && this._session.user) || {};
    const rows = [];

    for (const p of listing.prefixes || []) {
      rows.push(`<tr class="clickable" data-open="${escapeHtml(p.prefix)}">
        <td><div class="name"><span class="ico folder">📁</span>${escapeHtml(p.name)}</div></td>
        <td>—</td>
        <td>—</td>
        <td></td>
      </tr>`);
    }
    for (const o of listing.objects || []) {
      const del = admin
        ? `<button class="danger" data-delete="${escapeHtml(o.key)}">Delete</button>`
        : "";
      rows.push(`<tr>
        <td><div class="name"><span class="ico">📄</span>${escapeHtml(o.name)}</div></td>
        <td>${formatBytes(o.size)}</td>
        <td>${escapeHtml(formatTime(o.last_modified))}</td>
        <td>
          <div class="actions">
            <button class="ghost" data-download="${escapeHtml(o.key)}" data-name="${escapeHtml(o.name)}">Download</button>
            ${del}
          </div>
        </td>
      </tr>`);
    }

    const body =
      rows.length === 0
        ? `<tr><td colspan="4" class="empty">This folder is empty.</td></tr>`
        : rows.join("");

    const listingError = this._listingError
      ? `<div class="err" role="alert" data-listing-error>${escapeHtml(this._listingError)}</div>`
      : "";

    const adminBtns = admin
      ? `<button class="primary" id="uploadBtn">Upload</button>
         <button id="mkdirBtn">New folder</button>
         <input class="hidden-input" id="fileInput" type="file" multiple />`
      : "";

    const rootOptions = (this._roots || [])
      .map((r) => {
        const selected = r.id === this._root ? " selected" : "";
        const title = r.s3_uri || "";
        return `<option value="${escapeHtml(r.id)}"${selected} title="${escapeHtml(title)}">${escapeHtml(r.label)}</option>`;
      })
      .join("");

    const lockedRoot = this._lockRoot ? this._currentRoot() : null;
    const rootPicker = lockedRoot
      ? `<div class="bucket-pick">
            <label>S3</label>
            <div class="locked-uri" title="${escapeHtml(lockedRoot.s3_uri || "")}">${escapeHtml(lockedRoot.s3_uri || lockedRoot.label)}</div>
          </div>`
      : `<div class="bucket-pick">
            <label for="rootSelect">Select location</label>
            <select id="rootSelect" title="S3 location">${rootOptions}</select>
          </div>`;

    this._shadow.innerHTML = `
      <style>${STYLES}</style>
      <div class="wrap">
        <header>
          ${rootPicker}
          <div class="spacer"></div>
          <span class="pill ${admin ? "admin" : ""}">${admin ? "admin" : "read-only"}</span>
          <span class="user standalone">${escapeHtml(user.display_name || user.email || user.id || "")}</span>
          <button class="ghost standalone" id="logoutBtn">Logout</button>
        </header>
        <div class="toolbar">
          <div class="crumbs">${this._crumbs()}</div>
          <div class="spacer"></div>
          ${adminBtns}
          <button class="ghost" id="refreshBtn">Refresh</button>
        </div>
        <div class="drop${admin && !this._listingError ? " visible" : ""}" id="dropZone">Drop files here to upload into this folder</div>
        <div class="progress" id="progress"><span></span></div>
        ${listingError}
        ${
          this._listingError
            ? ""
            : `<table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Size</th>
              <th>Modified</th>
              <th></th>
            </tr>
          </thead>
          <tbody>${body}</tbody>
        </table>`
        }
        <div class="status" id="status"></div>
        <dialog id="mkdirDialog">
          <h3>New folder</h3>
          <p>Created under the current prefix.</p>
          <input id="mkdirName" placeholder="folder-name" />
          <div class="row">
            <button class="ghost" id="mkdirCancel">Cancel</button>
            <button class="primary" id="mkdirOk">Create</button>
          </div>
        </dialog>
        <dialog id="confirmDialog">
          <h3>Delete file?</h3>
          <p id="confirmMsg"></p>
          <div class="row">
            <button class="ghost" id="confirmCancel">Cancel</button>
            <button class="danger" id="confirmOk">Delete</button>
          </div>
        </dialog>
      </div>`;

    this._bind();
  }

  _bind() {
    const host = this._shadow;
    const rootSelect = host.getElementById("rootSelect");
    rootSelect?.addEventListener("change", () => {
      this._root = rootSelect.value || "";
      this._prefix = "";
      this._load();
    });
    host.getElementById("logoutBtn")?.addEventListener("click", () => this._logout());
    host.getElementById("refreshBtn")?.addEventListener("click", () => this._load());
    host.querySelectorAll(".crumbs a").forEach((a) => {
      a.addEventListener("click", (e) => {
        e.preventDefault();
        this._prefix = a.getAttribute("data-prefix") || "";
        this._load();
      });
    });
    host.querySelectorAll("tr[data-open]").forEach((tr) => {
      tr.addEventListener("click", () => {
        this._prefix = tr.getAttribute("data-open") || "";
        this._load();
      });
    });
    host.querySelectorAll("[data-download]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this._download(btn.getAttribute("data-download"), btn.getAttribute("data-name"));
      });
    });
    host.querySelectorAll("[data-delete]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this._confirmDelete(btn.getAttribute("data-delete"));
      });
    });

    const fileInput = host.getElementById("fileInput");
    host.getElementById("uploadBtn")?.addEventListener("click", () => fileInput?.click());
    fileInput?.addEventListener("change", () => {
      this._uploadFiles(fileInput.files);
      fileInput.value = "";
    });

    const drop = host.getElementById("dropZone");
    if (drop) {
      drop.addEventListener("dragover", (e) => {
        e.preventDefault();
        drop.classList.add("active");
      });
      drop.addEventListener("dragleave", () => drop.classList.remove("active"));
      drop.addEventListener("drop", (e) => {
        e.preventDefault();
        drop.classList.remove("active");
        this._uploadFiles(e.dataTransfer?.files);
      });
    }

    const mkdirDlg = host.getElementById("mkdirDialog");
    host.getElementById("mkdirBtn")?.addEventListener("click", () => {
      const input = host.getElementById("mkdirName");
      if (input) input.value = "";
      mkdirDlg?.showModal();
    });
    host.getElementById("mkdirCancel")?.addEventListener("click", () => mkdirDlg?.close());
    host.getElementById("mkdirOk")?.addEventListener("click", () => this._mkdir());
  }

  _setStatus(msg) {
    const el = this._shadow.getElementById("status");
    if (el) el.textContent = msg || "";
  }

  _setProgress(pct) {
    const wrap = this._shadow.getElementById("progress");
    const bar = this._shadow.querySelector("#progress span");
    const n = Math.max(0, Math.min(100, Number(pct) || 0));
    if (bar) bar.style.width = `${n}%`;
    wrap?.classList.toggle("active", n > 0);
  }

  _download(key, name) {
    const a = document.createElement("a");
    a.href = `${this._apiBase}/api/v1/files/object?${this._qs({ key })}`;
    a.download = name || "download";
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  _confirmDelete(key) {
    const dlg = this._shadow.getElementById("confirmDialog");
    const msg = this._shadow.getElementById("confirmMsg");
    if (msg) msg.textContent = key;
    const ok = this._shadow.getElementById("confirmOk");
    const cancel = this._shadow.getElementById("confirmCancel");
    const onOk = async () => {
      cleanup();
      dlg?.close();
      await this._delete(key);
    };
    const onCancel = () => {
      cleanup();
      dlg?.close();
    };
    const cleanup = () => {
      ok?.removeEventListener("click", onOk);
      cancel?.removeEventListener("click", onCancel);
    };
    ok?.addEventListener("click", onOk);
    cancel?.addEventListener("click", onCancel);
    dlg?.showModal();
  }

  async _delete(key) {
    this._setStatus(`Deleting ${key}…`);
    const res = await fetch(`${this._apiBase}/api/v1/files/object?${this._qs({ key })}`, {
      method: "DELETE",
      credentials: "include",
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      this._setStatus(body.error || `Delete failed (${res.status})`);
      return;
    }
    await this._load();
  }

  async _mkdir() {
    const input = this._shadow.getElementById("mkdirName");
    const name = String(input && input.value ? input.value : "").trim().replace(/\\/g, "/");
    this._shadow.getElementById("mkdirDialog")?.close();
    if (!name || name.includes("..") || name.includes("/")) {
      this._setStatus("Folder name must be a single path segment.");
      return;
    }
    const prefix = joinPrefix(this._prefix, `${name}/`);
    const res = await fetch(`${this._apiBase}/api/v1/files/prefix?${this._qs({ prefix })}`, {
      method: "PUT",
      credentials: "include",
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      this._setStatus(body.error || `Create folder failed (${res.status})`);
      return;
    }
    this._prefix = prefix;
    await this._load();
  }

  async _uploadFiles(fileList) {
    if (!fileList || !fileList.length) return;
    const files = Array.from(fileList);
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const key = joinPrefix(this._prefix, file.name);
      this._setStatus(`Uploading ${file.name} (${i + 1}/${files.length})…`);
      try {
        await this._putFile(key, file);
      } catch (err) {
        this._setStatus(err && err.message ? err.message : String(err));
        this._setProgress(0);
        return;
      }
    }
    this._setProgress(0);
    this._setStatus("");
    await this._load();
  }

  _putFile(key, file) {
    return new Promise((resolve, reject) => {
      const q = this._qs({ key });
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", `${this._apiBase}/api/v1/files/object?${q}`);
      xhr.withCredentials = true;
      xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) this._setProgress((e.loaded / e.total) * 100);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else {
          let msg = `Upload failed (${xhr.status})`;
          try {
            const body = JSON.parse(xhr.responseText);
            if (body.error) msg = body.error;
          } catch {
            /* ignore */
          }
          reject(new Error(msg));
        }
      };
      xhr.onerror = () => reject(new Error("Network error during upload"));
      xhr.send(file);
    });
  }

  async _logout() {
    await fetch(`${this._apiBase}/auth/logout`, { method: "POST", credentials: "include" });
    window.location.href = "/login";
  }
}

if (!customElements.get(S3_FILES_ELEMENT)) {
  customElements.define(S3_FILES_ELEMENT, VoS3Files);
}
