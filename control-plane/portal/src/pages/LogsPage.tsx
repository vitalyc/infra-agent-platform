import { useCallback, useEffect, useMemo, useState, type MouseEvent } from "react";
import { useSearchParams } from "react-router-dom";
import {
  fetchHostLogText,
  fetchHosts,
  fetchLogContent,
  fetchLogFiles,
  fetchServices,
  type HostListItem,
  type HostLogType,
  type LogFileEntry,
  type ServiceListItem,
} from "../api/client";
import { inputClassName, btnPrimaryClassName } from "../components/ui/portalUi";
import { LogSidebarDownloadButton } from "../components/LogSidebarDownloadButton";
import { downloadHostLogFile, downloadServiceLogFile } from "../lib/logDownload";
import { usePageTitle } from "../lib/pageTitle";
import { cn } from "../lib/statusUi";

const AUTO_REFRESH_MS = 30000;
const HOST_SERVICE_KEY = "__agent-service__";

const HOST_LOG_FILES: { id: HostLogType; label: string; hint: string }[] = [
  {
    id: "host_events",
    label: "Host events",
    hint: "Per-agent log upload history (uploaded / skipped / errors).",
  },
  {
    id: "file_upload",
    label: "File upload",
    hint: "Control-plane file upload outcomes for this agent.",
  },
  {
    id: "server",
    label: "Server",
    hint: "Control-plane server log (all hosts; agent_id is context only).",
  },
];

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

function parseHostLogType(raw: string | null): HostLogType {
  if (raw === "file_upload" || raw === "server" || raw === "host_events") return raw;
  return "host_events";
}

function isHostScopeFromParams(searchParams: URLSearchParams) {
  if (searchParams.get("scope") === "host") return true;
  const agentId = searchParams.get("agent_id") || "";
  return Boolean(agentId) && !searchParams.get("service_type") && !searchParams.get("instance_key");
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

type HostLogSidebarMeta = {
  bytes: number;
  records: number;
  loading?: boolean;
};

function summarizeLogText(text: string) {
  const content = String(text || "");
  if (!content.trim()) return { bytes: 0, records: 0, empty: true };
  const records = content.split("\n").filter((line) => line.trim().length > 0).length;
  return { bytes: new Blob([content]).size, records, empty: records === 0 };
}

function formatHostLogSubline(meta: HostLogSidebarMeta | undefined) {
  if (!meta || meta.loading) return "loading…";
  if (meta.records === 0) return "no data";
  return `${formatBytes(meta.bytes)} · ${meta.records} record${meta.records === 1 ? "" : "s"}`;
}

function hostLabel(h: HostListItem) {
  const name = h.display_hostname || h.agent_id;
  return name === h.agent_id ? h.agent_id : `${name} (${h.agent_id})`;
}

function toServiceRef(s: ServiceListItem): ServiceRef {
  return {
    agentId: s.host,
    serviceType: s.service,
    instanceKey: s.instance_key,
    label: `${s.service} · ${s.instance_key}`,
  };
}

export function LogsPage() {
  const [searchParams, setSearchParams] = useSearchParams();

  usePageTitle("Logs", "Host and service log files · tail or full view");

  const [hosts, setHosts] = useState<HostListItem[]>([]);
  const [services, setServices] = useState<ServiceListItem[]>([]);
  const [selectedHostId, setSelectedHostId] = useState("");
  const [serviceInstanceKey, setServiceInstanceKey] = useState(HOST_SERVICE_KEY);
  const [selectedFile, setSelectedFile] = useState("");
  const [logText, setLogText] = useState("");
  const [fileFilter, setFileFilter] = useState("");
  const [mode, setMode] = useState<"tail" | "full">("tail");
  const [lines, setLines] = useState(200);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [loadingLog, setLoadingLog] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [s3Files, setS3Files] = useState<LogFileEntry[]>([]);
  const [filesMeta, setFilesMeta] = useState<{ empty_hint?: string | null; prefix?: string } | null>(null);
  const [hostLogMeta, setHostLogMeta] = useState<Partial<Record<HostLogType, HostLogSidebarMeta>>>({});
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  const isHostScope = serviceInstanceKey === HOST_SERVICE_KEY;
  const selectedService = useMemo(
    () => (isHostScope ? null : parseServiceKey(serviceInstanceKey)),
    [isHostScope, serviceInstanceKey],
  );

  const hostServices = useMemo(
    () => services.filter((s) => s.host === selectedHostId).map(toServiceRef),
    [services, selectedHostId],
  );

  const filteredS3Files = useMemo(() => {
    const q = fileFilter.trim().toLowerCase();
    if (!q) return s3Files;
    return s3Files.filter((f) => f.basename.toLowerCase().includes(q));
  }, [s3Files, fileFilter]);

  const activeHostLog = isHostScope ? parseHostLogType(selectedFile || "host_events") : null;
  const activeHostLogMeta = HOST_LOG_FILES.find((f) => f.id === activeHostLog);

  const syncUrl = useCallback(
    (opts: {
      agentId: string;
      serviceInstance: string;
      file?: string;
    }) => {
      const next = new URLSearchParams();
      if (!opts.agentId) {
        setSearchParams(next, { replace: true });
        return;
      }
      next.set("agent_id", opts.agentId);
      if (opts.serviceInstance === HOST_SERVICE_KEY) {
        next.set("scope", "host");
        next.set("type", parseHostLogType(opts.file || "host_events"));
      } else {
        const ref = parseServiceKey(opts.serviceInstance);
        if (ref) {
          next.set("service_type", ref.serviceType);
          next.set("instance_key", ref.instanceKey);
        }
        if (opts.file) next.set("file", opts.file);
      }
      setSearchParams(next, { replace: true });
    },
    [setSearchParams],
  );

  useEffect(() => {
    Promise.all([fetchHosts(), fetchServices()])
      .then(([hostsResp, servicesResp]) => {
        setHosts(hostsResp.hosts || []);
        setServices(servicesResp.services || []);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(() => {
    const agentId = searchParams.get("agent_id") || "";
    const serviceType = searchParams.get("service_type") || "";
    const instanceKey = searchParams.get("instance_key") || "";
    const file = searchParams.get("file") || "";
    const type = searchParams.get("type") || "";

    if (agentId) setSelectedHostId(agentId);

    if (isHostScopeFromParams(searchParams)) {
      setServiceInstanceKey(HOST_SERVICE_KEY);
      setSelectedFile(parseHostLogType(type || file || "host_events"));
      return;
    }

    if (agentId && serviceType && instanceKey) {
      setServiceInstanceKey(serviceKey({ agentId, serviceType, instanceKey }));
      if (file) setSelectedFile(file);
    }
  }, [searchParams]);

  const loadS3Files = useCallback(async (ref: ServiceRef) => {
    setLoadingFiles(true);
    setError(null);
    try {
      const data = await fetchLogFiles(ref.agentId, ref.serviceType, ref.instanceKey);
      setS3Files(data.files || []);
      setFilesMeta({ empty_hint: data.empty_hint, prefix: data.prefix });
      setSelectedFile((prev) => {
        if (prev && (data.files || []).some((f) => f.basename === prev)) return prev;
        return (data.files || [])[0]?.basename || "";
      });
    } catch (e) {
      setS3Files([]);
      setFilesMeta(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingFiles(false);
    }
  }, []);

  const loadServiceLog = useCallback(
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

  const loadHostLog = useCallback(
    async (agentId: string, type: HostLogType) => {
      if (!agentId) {
        setLogText("");
        return;
      }
      setLoadingLog(true);
      setError(null);
      try {
        const data = await fetchHostLogText(agentId, { type, mode, lines });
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

  const refreshHostLogMeta = useCallback(async (agentId: string) => {
    const loadingMeta = Object.fromEntries(
      HOST_LOG_FILES.map((f) => [f.id, { bytes: 0, records: 0, loading: true }]),
    ) as Record<HostLogType, HostLogSidebarMeta>;
    setHostLogMeta(loadingMeta);

    const results = await Promise.all(
      HOST_LOG_FILES.map(async (f) => {
        try {
          const data = await fetchHostLogText(agentId, { type: f.id, mode: "full", lines: 10000 });
          const summary = summarizeLogText(data.content);
          return [f.id, { bytes: summary.bytes, records: summary.records, loading: false }] as const;
        } catch {
          return [f.id, { bytes: 0, records: 0, loading: false }] as const;
        }
      }),
    );
    setHostLogMeta(Object.fromEntries(results) as Record<HostLogType, HostLogSidebarMeta>);
  }, []);

  useEffect(() => {
    if (!selectedHostId || !isHostScope) {
      setHostLogMeta({});
      return;
    }
    void refreshHostLogMeta(selectedHostId);
  }, [selectedHostId, isHostScope, refreshHostLogMeta]);

  useEffect(() => {
    if (!selectedHostId) {
      setS3Files([]);
      setLogText("");
      return;
    }
    if (isHostScope) {
      setS3Files([]);
      setFilesMeta(null);
      if (!selectedFile || !HOST_LOG_FILES.some((f) => f.id === selectedFile)) {
        setSelectedFile("host_events");
      }
      return;
    }
    if (!selectedService) return;
    loadS3Files(selectedService);
  }, [selectedHostId, isHostScope, selectedService, loadS3Files, selectedFile]);

  useEffect(() => {
    if (!selectedHostId) {
      setLogText("");
      return;
    }
    if (isHostScope) {
      const type = parseHostLogType(selectedFile);
      loadHostLog(selectedHostId, type);
      return;
    }
    if (!selectedService || !selectedFile) {
      setLogText("");
      return;
    }
    loadServiceLog(selectedService, selectedFile);
  }, [selectedHostId, isHostScope, selectedService, selectedFile, loadHostLog, loadServiceLog]);

  useEffect(() => {
    if (!autoRefresh || !selectedHostId) return;
    const timer = window.setInterval(() => {
      if (isHostScope) {
        loadHostLog(selectedHostId, parseHostLogType(selectedFile));
      } else if (selectedService && selectedFile) {
        loadServiceLog(selectedService, selectedFile);
      }
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [
    autoRefresh,
    selectedHostId,
    isHostScope,
    selectedFile,
    selectedService,
    loadHostLog,
    loadServiceLog,
  ]);

  function handleHostChange(agentId: string) {
    setSelectedHostId(agentId);
    setServiceInstanceKey(HOST_SERVICE_KEY);
    setSelectedFile("host_events");
    setLogText("");
    syncUrl({ agentId, serviceInstance: HOST_SERVICE_KEY, file: "host_events" });
  }

  function handleServiceInstanceChange(key: string) {
    setServiceInstanceKey(key);
    setLogText("");
    if (key === HOST_SERVICE_KEY) {
      setSelectedFile("host_events");
      syncUrl({ agentId: selectedHostId, serviceInstance: HOST_SERVICE_KEY, file: "host_events" });
      return;
    }
    setSelectedFile("");
    syncUrl({ agentId: selectedHostId, serviceInstance: key });
  }

  function handleHostFileSelect(type: HostLogType) {
    setSelectedFile(type);
    syncUrl({ agentId: selectedHostId, serviceInstance: HOST_SERVICE_KEY, file: type });
  }

  function handleS3FileSelect(file: string) {
    setSelectedFile(file);
    if (selectedService) {
      syncUrl({
        agentId: selectedHostId,
        serviceInstance: serviceInstanceKey,
        file,
      });
    }
  }

  function handleReload() {
    if (!selectedHostId) return;
    if (isHostScope) {
      void refreshHostLogMeta(selectedHostId);
      loadHostLog(selectedHostId, parseHostLogType(selectedFile));
      return;
    }
    if (selectedService && selectedFile) loadServiceLog(selectedService, selectedFile);
  }

  async function handleDownloadHostLog(type: HostLogType, e: MouseEvent<HTMLButtonElement>) {
    e.stopPropagation();
    if (!selectedHostId) return;
    const meta = hostLogMeta[type];
    if (meta && !meta.loading && meta.records === 0) return;

    setDownloadingKey(type);
    setError(null);
    try {
      await downloadHostLogFile(selectedHostId, type);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloadingKey(null);
    }
  }

  async function handleDownloadS3File(file: string, e: MouseEvent<HTMLButtonElement>) {
    e.stopPropagation();
    if (!selectedService) return;

    setDownloadingKey(file);
    setError(null);
    try {
      await downloadServiceLogFile(
        selectedService.agentId,
        selectedService.serviceType,
        selectedService.instanceKey,
        file,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloadingKey(null);
    }
  }

  const viewerTitle = isHostScope
    ? `${activeHostLog || "host_events"} · ${selectedHostId}`
    : selectedFile || "(no file selected)";

  return (
    <div className="flex flex-col gap-4 h-full min-h-0">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1 min-w-[200px]">
          <label className="text-[10px] uppercase tracking-widest text-muted-foreground">Host</label>
          <select
            className={inputClassName("px-2 py-1.5")}
            value={selectedHostId}
            onChange={(e) => handleHostChange(e.target.value)}
          >
            <option value="">Select host…</option>
            {hosts.map((h) => (
              <option key={h.agent_id} value={h.agent_id}>
                {hostLabel(h)}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1 min-w-[280px] flex-1">
          <label className="text-[10px] uppercase tracking-widest text-muted-foreground">Service instance</label>
          <select
            className={inputClassName("px-2 py-1.5")}
            value={serviceInstanceKey}
            disabled={!selectedHostId}
            onChange={(e) => handleServiceInstanceChange(e.target.value)}
          >
            <option value={HOST_SERVICE_KEY}>agent-service</option>
            {hostServices.map((opt) => (
              <option key={serviceKey(opt)} value={serviceKey(opt)}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-[10px] uppercase tracking-widest text-muted-foreground">Mode</label>
          <select
            className={inputClassName("px-2 py-1.5")}
            value={mode}
            onChange={(e) => setMode(e.target.value as "tail" | "full")}
          >
            <option value="tail">Tail</option>
            <option value="full">Full</option>
          </select>
        </div>

        <div className="flex flex-col gap-1 w-24">
          <label className="text-[10px] uppercase tracking-widest text-muted-foreground">Lines</label>
          <input
            type="number"
            min={1}
            max={10000}
            className={inputClassName("px-2 py-1.5")}
            value={lines}
            onChange={(e) => setLines(Math.min(10000, Math.max(1, Number(e.target.value) || 200)))}
          />
        </div>

        <label className="flex items-center gap-2 text-sm text-muted-foreground pb-1.5">
          <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
          Auto-refresh 30s
        </label>

        <button
          type="button"
          className={btnPrimaryClassName()}
          disabled={!selectedHostId || loadingLog}
          onClick={handleReload}
        >
          {loadingLog ? "Loading…" : "Reload"}
        </button>
      </div>

      {activeHostLogMeta ? <div className="text-xs text-muted-foreground">{activeHostLogMeta.hint}</div> : null}
      {error ? <div className="text-red-400 text-sm">{error}</div> : null}

      {!selectedHostId ? (
        <div className="text-muted-foreground text-sm">
          Select a host to view agent-service logs or pick a service instance for S3 log files.
        </div>
      ) : (
        <div className="flex gap-3 flex-1 min-h-0" style={{ minHeight: "420px" }}>
          <div className="w-72 shrink-0 flex flex-col border border-border rounded bg-card min-h-0">
            <div className="p-2 border-b border-border">
              <input
                type="search"
                placeholder={isHostScope ? "Filter…" : "Filter files…"}
                className={cn(inputClassName(), "w-full px-2 py-1 text-xs")}
                value={fileFilter}
                onChange={(e) => setFileFilter(e.target.value)}
              />
            </div>
            <div className="flex-1 overflow-auto text-xs">
              {isHostScope ? (
                HOST_LOG_FILES.filter((f) => {
                  const q = fileFilter.trim().toLowerCase();
                  return !q || f.label.toLowerCase().includes(q);
                }).map((f) => {
                  const meta = hostLogMeta[f.id];
                  const canDownload = !meta?.loading && (meta?.records ?? 0) > 0;
                  return (
                    <div
                      key={f.id}
                      className={`flex items-start gap-0.5 border-b border-border/50 hover:bg-muted/30 ${
                        selectedFile === f.id ? "bg-muted/50" : ""
                      }`}
                    >
                      <button
                        type="button"
                        className="flex-1 min-w-0 text-left px-2 py-1.5"
                        onClick={() => handleHostFileSelect(f.id)}
                      >
                        <div className="font-mono truncate">{f.label}</div>
                        <div className="text-muted-foreground">{formatHostLogSubline(meta)}</div>
                      </button>
                      <LogSidebarDownloadButton
                        disabled={!canDownload}
                        loading={downloadingKey === f.id}
                        onClick={(e) => void handleDownloadHostLog(f.id, e)}
                      />
                    </div>
                  );
                })
              ) : loadingFiles ? (
                <div className="p-3 text-muted-foreground">Loading file list…</div>
              ) : filteredS3Files.length ? (
                filteredS3Files.map((f) => (
                  <div
                    key={f.basename}
                    className={`flex items-start gap-0.5 border-b border-border/50 hover:bg-muted/30 ${
                      selectedFile === f.basename ? "bg-muted/50" : ""
                    }`}
                  >
                    <button
                      type="button"
                      className="flex-1 min-w-0 text-left px-2 py-1.5"
                      onClick={() => handleS3FileSelect(f.basename)}
                    >
                      <div className="font-mono truncate">{f.basename}</div>
                      <div className="text-muted-foreground">{formatBytes(f.size)}</div>
                    </button>
                    <LogSidebarDownloadButton
                      loading={downloadingKey === f.basename}
                      onClick={(e) => void handleDownloadS3File(f.basename, e)}
                    />
                  </div>
                ))
              ) : (
                <div className="p-3 text-muted-foreground space-y-2">
                  <div>No log files found.</div>
                  {filesMeta?.prefix ? (
                    <div className="text-[10px] text-muted-foreground/60 break-all">S3 prefix: {filesMeta.prefix}</div>
                  ) : null}
                  {filesMeta?.empty_hint ? (
                    <div className="text-[10px] text-muted-foreground/60">{filesMeta.empty_hint}</div>
                  ) : null}
                </div>
              )}
            </div>
          </div>

          <div className="flex-1 flex flex-col border border-border rounded bg-card min-h-0 min-w-0">
            <div className="px-3 py-2 border-b border-border text-xs text-muted-foreground font-mono truncate">
              {viewerTitle}
            </div>
            <pre className="flex-1 overflow-auto p-3 text-xs font-mono text-foreground/90 whitespace-pre-wrap break-words m-0">
              {loadingLog && !logText ? "Loading log content…" : logText || "(empty)"}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
