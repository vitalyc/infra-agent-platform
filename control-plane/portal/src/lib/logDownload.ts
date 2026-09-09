import type { HostLogType } from "../api/client";

export function triggerTextDownload(text: string, filename: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

async function fetchTextOrThrow(url: string) {
  const res = await fetch(url, { credentials: "include", cache: "no-store" });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const payload = await res.json();
      message = String(payload.error || payload.message || message);
    } catch {
      // response may be plain text
    }
    throw new Error(message);
  }
  return res.text();
}

export async function downloadHostLogFile(agentId: string, type: HostLogType) {
  const q = new URLSearchParams({
    type,
    mode: "full",
    lines: "10000",
    format: "text",
    agent_id: agentId,
  });
  const text = await fetchTextOrThrow(`/api/v1/log-text?${q}`);
  triggerTextDownload(text, `${type}-${agentId}.log`);
}

export async function downloadServiceLogFile(
  agentId: string,
  serviceType: string,
  instanceKey: string,
  file: string,
) {
  const q = new URLSearchParams({
    service_type: serviceType,
    instance_key: instanceKey,
    file,
    mode: "full",
    lines: "5000",
    format: "text",
    max_bytes: "1048576",
    _ts: String(Date.now()),
  });
  const text = await fetchTextOrThrow(
    `/api/v1/agents/${encodeURIComponent(agentId)}/services/logs?${q}`,
  );
  triggerTextDownload(text, (file || "log.txt").replace(/[\\/]/g, "_"));
}
