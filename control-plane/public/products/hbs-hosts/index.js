var VoHbsHostsPilot=(function(u){"use strict";var r=typeof document<"u"?document.currentScript:null;const p=`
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
`;function h(s){try{return JSON.parse(s||"{}")}catch{return{}}}function g(s,t){const n=Array.isArray(t.products)?t.products:["*"];return n.includes("*")?!0:(Array.isArray(s.products)?s.products:[]).some(c=>n.includes(c))}function b(s){const t=String(s).toLowerCase();return t==="live"?"status-live":t==="dead"?"status-dead":t==="missing"?"status-missing":""}function y(s){const t=s&&s.memory;return!t||t.used_bytes==null?"—":`${(t.used_bytes/(1024*1024)).toFixed(0)} MB`}function a(s){return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}function S(){try{if(typeof{url:r&&r.tagName.toUpperCase()==="SCRIPT"&&r.src||new URL("index.js",document.baseURI).href}<"u"&&(r&&r.tagName.toUpperCase()==="SCRIPT"&&r.src||new URL("index.js",document.baseURI).href))return r&&r.tagName.toUpperCase()==="SCRIPT"&&r.src||new URL("index.js",document.baseURI).href}catch{}const s=document.currentScript;return s&&s.src?s.src:"(bundled)"}const l="vo-hbs-hosts";class v extends HTMLElement{constructor(){super(),this._shadow=this.attachShadow({mode:"open"})}connectedCallback(){this._renderLoading(),this._load()}_renderLoading(){this._shadow.innerHTML=`<style>${p}</style><div class="wrap"><div class="meta">Loading HBS hosts…</div></div>`}async _load(){const t=h(this.getAttribute("scope")),n=this.getAttribute("api-base")||"";try{const e=await fetch(`${n}/api/v1/hosts`,{credentials:"include"});if(!e.ok){const d=await e.json().catch(()=>({}));throw new Error(d.error||`HTTP ${e.status}`)}const c=await e.json(),i=Array.isArray(c.hosts)?c.hosts:[],m=i.filter(d=>g(d,t));this._render(m,t,i.length,n)}catch(e){this._shadow.innerHTML=`<style>${p}</style><div class="err">${String(e.message||e)}</div>`}}_render(t,n,e,c){const i=(n.products||["*"]).join(", "),m=c||window.location.origin,d=t.length===0?`<tr><td colspan="5" class="empty">No hosts in scope (${i})</td></tr>`:t.map(o=>{const w=o.display_hostname||o.agent_id,f=o.agent_status||"unknown",_=o.metrics&&o.metrics.cpu_percent!=null?`${o.metrics.cpu_percent}%`:"—",$=(o.products||[]).join(", ")||"—";return`<tr>
                <td><span class="status ${b(f)}">${f}</span></td>
                <td>${a(w)}</td>
                <td>${a(o.agent_id)}</td>
                <td>${_} · ${y(o.metrics)}</td>
                <td>${a($)}</td>
              </tr>`}).join("");this._shadow.innerHTML=`
      <style>${p}</style>
      <div class="wrap">
        <div>
          <div class="badge">Product WC · ${l}</div>
          <h2 class="title">HBS Hosts (pilot)</h2>
          <div class="meta">Scope products: ${a(i)} · showing ${t.length} of ${e} hosts</div>
          <div class="meta">Data: ${a(m)}/api/v1/hosts · WC script: ${a(S())}</div>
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
          <tbody>${d}</tbody>
        </table>
      </div>`}}return customElements.get(l)||customElements.define(l,v),u.HBS_HOSTS_ELEMENT=l,Object.defineProperty(u,Symbol.toStringTag,{value:"Module"}),u})({});
