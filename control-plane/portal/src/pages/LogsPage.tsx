import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  fetchLogContent,
  fetchLogFiles,
  fetchServices,
  type LogFileEntry,
  type ServiceListItem,
} from "../api/client";
import { inputClassName, btnPrimaryClassName } from "../components/ui/portalUi";
import { usePageTitle } from "../lib/pageTitle";

const AUTO_REFRESH_MS = 30000;

type ServiceRef = {
  agentId: string;
  serviceType: string;
  instanceKey: string;
  label: string;
};

function serviceKey(ref: Pick<ServiceRef, "agentId" | "serviceType" | "instanceKey">) {
  return `${ref.agentId}\0${ref.serviceType}\0${ref.instanceKey}`;
}

function parseServiceKey(key: string): ServiceRef | null {
  const [agentId, serviceType, instanceKey] = key.split("\0");
  if (!agentId || !serviceType || !instanceKey) return null;
  return { agentId, serviceType, instanceKey, label: key };
}

function formatBytes(n: number) {
  if (!Number.isFinite(n) || n < 0) return "? B";
  if (n < 1024) return `${n} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

function toServiceRef(s: ServiceListItem): ServiceRef {
  const host = s.display_hostname || s.host;
  return {
    agentId: s.host,
    serviceType: s.service,
    instanceKey: s.instance_key,
    label: `${host} · ${s.service} · ${s.instance_key}`,
  };
}

export function LogsPage() {
  usePageTitle("Logs", "S3 log files per service instance · tail or full file view");
  const [searchParams, setSearchParams] = useSearchParams();
  const [services, setServices] = useState<ServiceListItem[]>([]);
  const [selectedKey, setSelectedKey] = useState("");
  const [files, setFiles] = useState<LogFileEntry[]>([]);
  const [filesMeta, setFilesMeta] = useState<{ empty_hint?: string | null; prefix?: string } | null>(null);
  const [selectedFile, setSelectedFile] = useState("");
  const [logText, setLogText] = useState("");
  const [fileFilter, setFileFilter] = useState("");
  const [mode, setMode] = useState<"tail" | "full">("tail");
  const [lines, setLines] = useState(200);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [loadingLog, setLoadingLog] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const serviceOptions = useMemo(() => services.map(toServiceRef), [services]);

  const selected = useMemo(() => parseServiceKey(selectedKey), [selectedKey]);

  const filteredFiles = useMemo(() => {
    const q = fileFilter.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => f.basename.toLowerCase().includes(q));
  }, [files, fileFilter]);

  const syncUrl = useCallback(
    (ref: ServiceRef | null, file?: string) => {
      const next = new URLSearchParams();
      if (ref) {
        next.set("agent_id", ref.agentId);
        next.set("service_type", ref.serviceType);
        next.set("instance_key", ref.instanceKey);
      }
      if (file) next.set("file", file);
      setSearchParams(next, { replace: true });
    },
    [setSearchParams],
  );

  useEffect(() => {
    fetchServices()
      .then((data) => setServices(data.services || []))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    const agentId = searchParams.get("agent_id") || "";
    const serviceType = searchParams.get("service_type") || "";
    const instanceKey = searchParams.get("instance_key") || "";
    const file = searchParams.get("file") || "";
    if (agentId && serviceType && instanceKey) {
      setSelectedKey(serviceKey({ agentId, serviceType, instanceKey }));
    }
    if (file) setSelectedFile(file);
  }, [searchParams]);

  const loadFiles = useCallback(async (ref: ServiceRef) => {
    setLoadingFiles(true);
    setError(null);
    try {
      const data = await fetchLogFiles(ref.agentId, ref.serviceType, ref.instanceKey);
      setFiles(data.files || []);
      setFilesMeta({ empty_hint: data.empty_hint, prefix: data.prefix });
      setSelectedFile((prev) => {
        if (prev && (data.files || []).some((f) => f.basename === prev)) return prev;
        return (data.files || [])[0]?.basename || "";
      });
    } catch (e) {
      setFiles([]);
      setFilesMeta(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingFiles(false);
    }
  }, []);

  const loadLog = useCallback(
    async (ref: ServiceRef, file: string) => {
      if (!file) {
        setLogText("");
        return;
      }
      setLoadingLog(true);
      setError(null);
      try {
        const data = await fetchLogContent(ref.agentId, ref.serviceType, ref.instanceKey, file, {
          mode,
          lines,
        });
        setLogText(data.content || "");
      } catch (e) {
        setLogText("");
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoadingLog(false);
      }
    },
    [lines, mode],
  );

  useEffect(() => {
    if (!selected) {
      setFiles([]);
      setLogText("");
      return;
    }
    loadFiles(selected);
  }, [selected, loadFiles]);

  useEffect(() => {
    if (!selected || !selectedFile) {
      setLogText("");
      return;
    }
    loadLog(selected, selectedFile);
  }, [selected, selectedFile, loadLog]);

  useEffect(() => {
    if (!autoRefresh || !selected || !selectedFile) return;
    const timer = window.setInterval(() => {
      loadLog(selected, selectedFile);
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [autoRefresh, selected, selectedFile, loadLog]);

  function handleServiceChange(key: string) {
    setSelectedKey(key);
    setSelectedFile("");
    setLogText("");
    const ref = parseServiceKey(key);
    syncUrl(ref);
  }

  function handleFileSelect(file: string) {
    setSelectedFile(file);
    if (selected) syncUrl(selected, file);
  }

  return (
    <div className="flex flex-col gap-4 h-full min-h-0">

      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1 min-w-[280px] flex-1">
          <label className="text-[10px] uppercase tracking-widest text-muted-foreground">Service instance</label>
          <select
            className={inputClassName("px-2 py-1.5")}
            value={selectedKey}
            onChange={(e) => handleServiceChange(e.target.value)}
          >
            <option value="">Select host / service / instance…</option>
            {serviceOptions.map((opt) => (
              <option key={serviceKey(opt)} value={serviceKey(opt)}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-[10px] uppercase tracking-widest text-white/40">Mode</label>
          <select
            className="bg-[#0f141e] border border-white/10 rounded px-2 py-1.5 text-sm"
            value={mode}
            onChange={(e) => setMode(e.target.value as "tail" | "full")}
          >
            <option value="tail">Tail</option>
            <option value="full">Full</option>
          </select>
        </div>
        <div className="flex flex-col gap-1 w-24">
          <label className="text-[10px] uppercase tracking-widest text-white/40">Lines</label>
          <input
            type="number"
            min={1}
            max={5000}
            className="bg-[#0f141e] border border-white/10 rounded px-2 py-1.5 text-sm"
            value={lines}
            onChange={(e) => setLines(Math.min(5000, Math.max(1, Number(e.target.value) || 200)))}
          />
        </div>
        <label className="flex items-center gap-2 text-sm text-white/70 pb-1.5">
          <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
          Auto-refresh 30s
        </label>
        <button
          type="button"
          className={btnPrimaryClassName()}
          disabled={!selected || !selectedFile || loadingLog}
          onClick={() => selected && selectedFile && loadLog(selected, selectedFile)}
        >
          {loadingLog ? "Loading…" : "Reload"}
        </button>
      </div>

      {error ? <div className="text-red-400 text-sm">{error}</div> : null}

      {!selected ? (
        <div className="text-white/50 text-sm">
          Pick a service instance to browse S3 log files. Deep link via{" "}
          <code className="text-white/70">?agent_id=&amp;service_type=&amp;instance_key=</code>
        </div>
      ) : (
        <div className="flex gap-3 flex-1 min-h-0" style={{ minHeight: "420px" }}>
          <div className="w-72 shrink-0 flex flex-col border border-white/10 rounded bg-[#0a0e16] min-h-0">
            <div className="p-2 border-b border-white/10">
              <input
                type="search"
                placeholder="Filter files…"
                className="w-full bg-[#0f141e] border border-white/10 rounded px-2 py-1 text-xs"
                value={fileFilter}
                onChange={(e) => setFileFilter(e.target.value)}
              />
            </div>
            <div className="flex-1 overflow-auto text-xs">
              {loadingFiles ? (
                <div className="p-3 text-white/50">Loading file list…</div>
              ) : filteredFiles.length ? (
                filteredFiles.map((f) => (
                  <button
                    key={f.basename}
                    type="button"
                    className={`w-full text-left px-2 py-1.5 border-b border-white/5 hover:bg-white/5 ${
                      selectedFile === f.basename ? "bg-white/10" : ""
                    }`}
                    onClick={() => handleFileSelect(f.basename)}
                  >
                    <div className="font-mono truncate">{f.basename}</div>
                    <div className="text-white/40">{formatBytes(f.size)}</div>
                  </button>
                ))
              ) : (
                <div className="p-3 text-white/50 space-y-2">
                  <div>No log files found.</div>
                  {filesMeta?.prefix ? (
                    <div className="text-[10px] text-white/30 break-all">S3 prefix: {filesMeta.prefix}</div>
                  ) : null}
                  {filesMeta?.empty_hint ? (
                    <div className="text-[10px] text-white/30">{filesMeta.empty_hint}</div>
                  ) : null}
                </div>
              )}
            </div>
          </div>

          <div className="flex-1 flex flex-col border border-white/10 rounded bg-[#05080f] min-h-0 min-w-0">
            <div className="px-3 py-2 border-b border-white/10 text-xs text-white/50 font-mono truncate">
              {selectedFile || "(no file selected)"}
            </div>
            <pre className="flex-1 overflow-auto p-3 text-xs font-mono text-white/85 whitespace-pre-wrap break-words m-0">
              {loadingLog && !logText ? "Loading log content…" : logText || "(empty)"}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
