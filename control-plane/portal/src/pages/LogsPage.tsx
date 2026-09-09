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
import {
  AGENT_CONSOLE_HOST_LOG_ID,
  AGENT_CONSOLE_INSTANCE_KEY,
  AGENT_CONSOLE_SERVICE_TYPE,
} from "../lib/agentConsoleLogs";
import { usePageTitle } from "../lib/pageTitle";
import { cn } from "../lib/statusUi";

const AUTO_REFRESH_MS = 30000;
const HOST_SERVICE_KEY = "__agent-service__";

function s3FileId(f: LogFileEntry) {
  return f.rel_path || f.basename;
}

const HOST_OPS_LOG_FILES: { id: HostLogType; label: string; hint: string }[] = [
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

const AGENT_CONSOLE_ENTRY = {
  id: AGENT_CONSOLE_HOST_LOG_ID,
  label: "Agent console",
  hint: "Agent-service PM2 stdout/stderr (out.log / err.log) uploaded from the host.",
} as const;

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

function isAgentConsoleType(raw: string | null | undefined) {
  return String(raw || "") === AGENT_CONSOLE_HOST_LOG_ID;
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

function agentConsoleRef(agentId: string): ServiceRef {
  return {
    agentId,
    serviceType: AGENT_CONSOLE_SERVICE_TYPE,
    instanceKey: AGENT_CONSOLE_INSTANCE_KEY,
    label: "Agent console",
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
  const [agentConsoleMeta, setAgentConsoleMeta] = useState<HostLogSidebarMeta | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  /** When true, host scope shows agent console S3 files instead of ops text logs. */
  const [agentConsoleOpen, setAgentConsoleOpen] = useState(false);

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
    return s3Files.filter((f) => s3FileId(f).toLowerCase().includes(q) || f.basename.toLowerCase().includes(q));
  }, [s3Files, fileFilter]);

  const activeOpsLog = isHostScope && !agentConsoleOpen ? parseHostLogType(selectedFile || "host_events") : null;
  const activeOpsLogMeta = HOST_OPS_LOG_FILES.find((f) => f.id === activeOpsLog);

  const syncUrl = useCallback(
    (opts: {
      agentId: string;
      serviceInstance: string;
      file?: string;
      agentConsole?: boolean;
    }) => {
      const next = new URLSearchParams();
      if (!opts.agentId) {
        setSearchParams(next, { replace: true });
        return;
      }
      next.set("agent_id", opts.agentId);
      if (opts.serviceInstance === HOST_SERVICE_KEY) {
        next.set("scope", "host");
        if (opts.agentConsole) {
          next.set("type", AGENT_CONSOLE_HOST_LOG_ID);
          if (opts.file && opts.file !== AGENT_CONSOLE_HOST_LOG_ID) next.set("file", opts.file);
        } else {
          next.set("type", parseHostLogType(opts.file || "host_events"));
        }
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
      if (isAgentConsoleType(type)) {
        setAgentConsoleOpen(true);
        setSelectedFile(file || "");
      } else {
        setAgentConsoleOpen(false);
        setSelectedFile(parseHostLogType(type || file || "host_events"));
      }
      return;
    }

    if (agentId && serviceType && instanceKey) {
      setAgentConsoleOpen(false);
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
      setFilesMeta({
        empty_hint:
          data.empty_hint ||
          (ref.serviceType === AGENT_CONSOLE_SERVICE_TYPE
            ? "Waiting for agent log upload (out.log / err.log)…"
            : null),
        prefix: data.prefix,
      });
      setSelectedFile((prev) => {
        if (prev && (data.files || []).some((f) => s3FileId(f) === prev)) return prev;
        return (data.files || [])[0] ? s3FileId((data.files || [])[0]) : "";
      });
      if (ref.serviceType === AGENT_CONSOLE_SERVICE_TYPE) {
        const files = data.files || [];
        const bytes = files.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
        setAgentConsoleMeta({ bytes, records: files.length, loading: false });
      }
    } catch (e) {
      setS3Files([]);
      setFilesMeta(null);
      setError(e instanceof Error ? e.message : String(e));
      if (ref.serviceType === AGENT_CONSOLE_SERVICE_TYPE) {
        setAgentConsoleMeta({ bytes: 0, records: 0, loading: false });
      }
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
      HOST_OPS_LOG_FILES.map((f) => [f.id, { bytes: 0, records: 0, loading: true }]),
    ) as Record<HostLogType, HostLogSidebarMeta>;
    setHostLogMeta(loadingMeta);
    setAgentConsoleMeta({ bytes: 0, records: 0, loading: true });

    const results = await Promise.all(
      HOST_OPS_LOG_FILES.map(async (f) => {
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

    try {
      const data = await fetchLogFiles(agentId, AGENT_CONSOLE_SERVICE_TYPE, AGENT_CONSOLE_INSTANCE_KEY);
      const files = data.files || [];
      const bytes = files.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
      setAgentConsoleMeta({ bytes, records: files.length, loading: false });
    } catch {
      setAgentConsoleMeta({ bytes: 0, records: 0, loading: false });
    }
  }, []);

  useEffect(() => {
    if (!selectedHostId || !isHostScope) {
      setHostLogMeta({});
      setAgentConsoleMeta(null);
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
    if (isHostScope && agentConsoleOpen) {
      void loadS3Files(agentConsoleRef(selectedHostId));
      return;
    }
    if (isHostScope) {
      setS3Files([]);
      setFilesMeta(null);
      if (!selectedFile || !HOST_OPS_LOG_FILES.some((f) => f.id === selectedFile)) {
        if (!isAgentConsoleType(selectedFile)) setSelectedFile("host_events");
      }
      return;
    }
    if (!selectedService) return;
    void loadS3Files(selectedService);
  }, [selectedHostId, isHostScope, agentConsoleOpen, selectedService, loadS3Files, selectedFile]);

  useEffect(() => {
    if (!selectedHostId) {
      setLogText("");
      return;
    }
    if (isHostScope && agentConsoleOpen) {
      if (!selectedFile) {
        setLogText("");
        return;
      }
      void loadServiceLog(agentConsoleRef(selectedHostId), selectedFile);
      return;
    }
    if (isHostScope) {
      const type = parseHostLogType(selectedFile);
      void loadHostLog(selectedHostId, type);
      return;
    }
    if (!selectedService || !selectedFile) {
      setLogText("");
      return;
    }
    void loadServiceLog(selectedService, selectedFile);
  }, [
    selectedHostId,
    isHostScope,
    agentConsoleOpen,
    selectedService,
    selectedFile,
    loadHostLog,
    loadServiceLog,
  ]);

  useEffect(() => {
    if (!autoRefresh || !selectedHostId) return;
    const timer = window.setInterval(() => {
      if (isHostScope && agentConsoleOpen) {
        if (selectedFile) void loadServiceLog(agentConsoleRef(selectedHostId), selectedFile);
      } else if (isHostScope) {
        void loadHostLog(selectedHostId, parseHostLogType(selectedFile));
      } else if (selectedService && selectedFile) {
        void loadServiceLog(selectedService, selectedFile);
      }
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [
    autoRefresh,
    selectedHostId,
    isHostScope,
    agentConsoleOpen,
    selectedFile,
    selectedService,
    loadHostLog,
    loadServiceLog,
  ]);

  function handleHostChange(agentId: string) {
    setSelectedHostId(agentId);
    setServiceInstanceKey(HOST_SERVICE_KEY);
    setAgentConsoleOpen(false);
    setSelectedFile("host_events");
    setLogText("");
    syncUrl({ agentId, serviceInstance: HOST_SERVICE_KEY, file: "host_events" });
  }

  function handleServiceInstanceChange(key: string) {
    setServiceInstanceKey(key);
    setLogText("");
    if (key === HOST_SERVICE_KEY) {
      setAgentConsoleOpen(false);
      setSelectedFile("host_events");
      syncUrl({ agentId: selectedHostId, serviceInstance: HOST_SERVICE_KEY, file: "host_events" });
      return;
    }
    setAgentConsoleOpen(false);
    setSelectedFile("");
    syncUrl({ agentId: selectedHostId, serviceInstance: key });
  }

  function handleHostOpsSelect(type: HostLogType) {
    setAgentConsoleOpen(false);
    setSelectedFile(type);
    syncUrl({ agentId: selectedHostId, serviceInstance: HOST_SERVICE_KEY, file: type });
  }

  function handleOpenAgentConsole() {
    setAgentConsoleOpen(true);
    setSelectedFile("");
    syncUrl({
      agentId: selectedHostId,
      serviceInstance: HOST_SERVICE_KEY,
      agentConsole: true,
    });
  }

  function handleS3FileSelect(file: string) {
    setSelectedFile(file);
    if (isHostScope && agentConsoleOpen) {
      syncUrl({
        agentId: selectedHostId,
        serviceInstance: HOST_SERVICE_KEY,
        agentConsole: true,
        file,
      });
      return;
    }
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
    if (isHostScope && agentConsoleOpen) {
      void loadS3Files(agentConsoleRef(selectedHostId));
      if (selectedFile) void loadServiceLog(agentConsoleRef(selectedHostId), selectedFile);
      return;
    }
    if (isHostScope) {
      void refreshHostLogMeta(selectedHostId);
      void loadHostLog(selectedHostId, parseHostLogType(selectedFile));
      return;
    }
    if (selectedService && selectedFile) void loadServiceLog(selectedService, selectedFile);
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
    const ref =
      isHostScope && agentConsoleOpen ? agentConsoleRef(selectedHostId) : selectedService;
    if (!ref) return;

    setDownloadingKey(file);
    setError(null);
    try {
      await downloadServiceLogFile(ref.agentId, ref.serviceType, ref.instanceKey, file);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloadingKey(null);
    }
  }

  const viewerTitle =
    isHostScope && agentConsoleOpen
      ? `${selectedFile || "(no file)"} · agent console · ${selectedHostId}`
      : isHostScope
        ? `${activeOpsLog || "host_events"} · ${selectedHostId}`
        : selectedFile || "(no file selected)";

  const showS3Sidebar = !isHostScope || agentConsoleOpen;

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

      {isHostScope && !agentConsoleOpen && activeOpsLogMeta ? (
        <div className="text-xs text-muted-foreground">{activeOpsLogMeta.hint}</div>
      ) : null}
      {isHostScope && agentConsoleOpen ? (
        <div className="text-xs text-muted-foreground">{AGENT_CONSOLE_ENTRY.hint}</div>
      ) : null}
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
                placeholder={showS3Sidebar ? "Filter files…" : "Filter…"}
                className={cn(inputClassName(), "w-full px-2 py-1 text-xs")}
                value={fileFilter}
                onChange={(e) => setFileFilter(e.target.value)}
              />
            </div>
            <div className="flex-1 overflow-auto text-xs">
              {isHostScope && !agentConsoleOpen ? (
                <>
                  {HOST_OPS_LOG_FILES.filter((f) => {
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
                          onClick={() => handleHostOpsSelect(f.id)}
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
                  })}
                  {(!fileFilter.trim() ||
                    AGENT_CONSOLE_ENTRY.label.toLowerCase().includes(fileFilter.trim().toLowerCase())) && (
                    <div
                      className={`flex items-start gap-0.5 border-b border-border/50 hover:bg-muted/30 ${
                        agentConsoleOpen ? "bg-muted/50" : ""
                      }`}
                    >
                      <button
                        type="button"
                        className="flex-1 min-w-0 text-left px-2 py-1.5"
                        onClick={handleOpenAgentConsole}
                      >
                        <div className="font-mono truncate">{AGENT_CONSOLE_ENTRY.label}</div>
                        <div className="text-muted-foreground">
                          {formatHostLogSubline(agentConsoleMeta || undefined)}
                        </div>
                      </button>
                    </div>
                  )}
                </>
              ) : loadingFiles ? (
                <div className="p-3 text-muted-foreground">Loading file list…</div>
              ) : (
                <>
                  {isHostScope && agentConsoleOpen ? (
                    <button
                      type="button"
                      className="w-full text-left px-2 py-1.5 border-b border-border/50 text-muted-foreground hover:bg-muted/30"
                      onClick={() => handleHostOpsSelect("host_events")}
                    >
                      ← Host logs
                    </button>
                  ) : null}
                  {filteredS3Files.length ? (
                    filteredS3Files.map((f) => (
                      <div
                        key={f.key || s3FileId(f)}
                        className={`flex items-start gap-0.5 border-b border-border/50 hover:bg-muted/30 ${
                          selectedFile === s3FileId(f) ? "bg-muted/50" : ""
                        }`}
                      >
                        <button
                          type="button"
                          className="flex-1 min-w-0 text-left px-2 py-1.5"
                          onClick={() => handleS3FileSelect(s3FileId(f))}
                        >
                          <div className="font-mono truncate">{s3FileId(f)}</div>
                          <div className="text-muted-foreground">{formatBytes(f.size)}</div>
                        </button>
                        <LogSidebarDownloadButton
                          loading={downloadingKey === s3FileId(f)}
                          onClick={(e) => void handleDownloadS3File(s3FileId(f), e)}
                        />
                      </div>
                    ))
                  ) : (
                    <div className="p-3 text-muted-foreground space-y-2">
                      <div>No log files found.</div>
                      {filesMeta?.prefix ? (
                        <div className="text-[10px] text-muted-foreground/60 break-all">
                          S3 prefix: {filesMeta.prefix}
                        </div>
                      ) : null}
                      {filesMeta?.empty_hint ? (
                        <div className="text-[10px] text-muted-foreground/60">{filesMeta.empty_hint}</div>
                      ) : null}
                    </div>
                  )}
                </>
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
