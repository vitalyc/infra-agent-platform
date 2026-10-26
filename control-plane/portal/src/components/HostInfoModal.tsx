import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import type { HostDetail, HostListItem } from "../api/client";
import { PortalModal } from "./ui/portalUi";
import { copyTextToClipboard } from "../lib/copyText";
import { formatRelativeTime } from "../lib/hostUi";
import { formatAbsoluteUtc, formatSleepUntil } from "../lib/sleepTime";

type HostInfoModalProps = {
  host: HostListItem;
  detail: HostDetail | null;
  onClose: () => void;
};

type AddressRow = { label: string; address: string };

export function HostInfoModal({ host, detail, onClose }: HostInfoModalProps) {
  const facts = detail?.host_facts && typeof detail.host_facts === "object" ? detail.host_facts : {};
  const status = detail?.host_status && typeof detail.host_status === "object" ? detail.host_status : {};
  const injecto = detail?.injecto || host.injecto || null;
  const name = host.display_hostname || readString(facts.hostname) || host.agent_id;
  const instanceId = host.ec2_instance_id || readString(nested(facts, "network", "ec2", "instance_id"));
  const addresses = addressRows(host, facts);
  const sleep = host.sleep;
  const sleeping = host.agent_status === "sleeping";
  const uptime = readNumber(status.uptime_seconds);

  return (
    <PortalModal title="Host info" description={name} onClose={onClose} size="lg">
      <Section title="Identity">
        <InfoRow label="Name" value={name} copy />
        <InfoRow label="Agent ID" value={host.agent_id} copy />
        <InfoRow label="Instance ID" value={instanceId || "—"} copy={Boolean(instanceId)} />
        <InfoRow label="Platform" value={[host.os_family, host.commands_platform].filter(Boolean).join(" · ") || "—"} />
        <InfoRow label="Host type" value={host.host_type || "—"} />
        {anydeskRows(facts).map((row) => (
          <InfoRow key={`${row.label}:${row.value}`} label={row.label} value={row.value} copy />
        ))}
      </Section>
      <Section title="Network">
        {addresses.map((row) => (
          <InfoRow key={`${row.label}:${row.address}`} label={row.label} value={row.address} copy />
        ))}
        <InfoRow
          label="MAC"
          value={host.macs && host.macs.length ? host.macs.join(", ") : "—"}
          copy={Boolean(host.macs && host.macs.length)}
        />
      </Section>
      <Section title="Agent">
        <InfoRow label="Agent version" value={host.agent_version || "—"} />
        <InfoRow label="Last ping" value={lastPing(host.last_seen_at)} />
        <InfoRow label="Status" value={host.agent_status === "sleeping" ? "Quiet" : host.agent_status || "—"} />
        <InfoRow label="Uptime" value={uptime == null ? "—" : formatUptime(uptime)} />
      </Section>
      <Section title="Injecto">
        <InfoRow label="Injecto" value={injectoPresent(injecto)} />
        <InfoRow label="Injecto version" value={injecto?.injecto_version || "—"} />
        <InfoRow label="MediaLook" value={injecto?.medialook_version || "—"} />
        <InfoRow label="ML plugin" value={injecto?.medialook_plugin || "—"} />
        <InfoRow label="Bluefish" value={[injecto?.bluefish_mode, injecto?.bluefish_version].filter(Boolean).join(" · ") || "—"} />
        <InfoRow label="NVIDIA" value={nvidiaLabel(host, injecto)} />
      </Section>
      <Section title="Quiet Mode">
        <InfoRow label="Quiet" value={sleepLabel(sleeping, sleep)} />
      </Section>
      <Section title="Workload">
        <InfoRow label="Products" value={listText(host.products)} />
        <InfoRow label="Environments" value={listText(host.environments)} />
        <InfoRow
          label="Services"
          value={`${host.service_counts.live} live · ${host.service_counts.missing} missing · ${host.service_counts.dead} dead`}
        />
        <InfoRow
          label="Alerts"
          value={host.alert_counts ? `${host.alert_counts.open} open · ${host.alert_counts.last_24h} in 24h` : "—"}
        />
      </Section>
      <Section title="Resources">
        <InfoRow label="CPU" value={percentText(host.metrics?.cpu_percent)} />
        <InfoRow label="Memory" value={memoryText(host.metrics?.memory)} />
        <InfoRow label="Disk" value={diskText(host.metrics?.disk)} />
      </Section>
    </PortalModal>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mb-3">
      <div className="text-[10px] font-mono uppercase tracking-wide text-muted-foreground/50 mb-1">{title}</div>
      {children}
    </div>
  );
}

function InfoRow({ label, value, copy }: { label: string; value: string; copy?: boolean }) {
  return (
    <div className="grid grid-cols-[8.5rem_1fr] gap-2 py-1 border-b border-border/30 items-start">
      <div className="text-[10px] font-mono uppercase tracking-wide text-muted-foreground/60 pt-0.5">{label}</div>
      {copy && value && value !== "—" ? <CopyValue value={value} /> : <div className="text-xs font-mono text-foreground break-all">{value || "—"}</div>}
    </div>
  );
}

function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await copyTextToClipboard(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-1 min-w-0">
      <span className="font-mono text-xs text-foreground break-all">{value}</span>
      <button
        type="button"
        className="shrink-0 p-1 rounded text-muted-foreground/60 hover:text-foreground hover:bg-muted/60"
        title={copied ? "Copied" : "Copy"}
        aria-label={copied ? "Copied" : `Copy ${value}`}
        onClick={() => void copy()}
      >
        {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
      </button>
    </span>
  );
}

function addressRows(host: HostListItem, facts: Record<string, unknown>): AddressRow[] {
  const rows: AddressRow[] = [];
  const seen = new Set<string>();
  function add(label: string, address: string | null | undefined) {
    const value = String(address || "").trim();
    if (!value || seen.has(value)) return;
    seen.add(value);
    rows.push({ label, address: value });
  }
  add("Internal IP", host.internal_ip);
  add("External IP", host.public_ip);
  const network = facts.network && typeof facts.network === "object" ? (facts.network as Record<string, unknown>) : {};
  const interfaces = Array.isArray(network.interfaces) ? network.interfaces : [];
  for (const row of interfaces) {
    if (!row || typeof row !== "object") continue;
    const address = String((row as { address?: unknown }).address || "").trim();
    const name = String((row as { interface?: unknown }).interface || "").trim();
    add(name ? `IP ${name}` : "IP", address);
  }
  if (!rows.length) rows.push({ label: "IP", address: "—" });
  return rows;
}

function anydeskRows(facts: Record<string, unknown>) {
  const anydesk = facts.anydesk;
  if (!anydesk || typeof anydesk !== "object") return [];
  const record = anydesk as { id?: unknown; system_id?: unknown; user_ids?: unknown };
  const systemId = readString(record.system_id);
  const userIds = Array.isArray(record.user_ids) ? record.user_ids.map(readString).filter(Boolean) : [];
  const rows: { label: string; value: string }[] = [];
  if (systemId) rows.push({ label: "AnyDesk ID", value: systemId });
  for (const id of userIds) {
    if (id === systemId) continue;
    rows.push({ label: rows.length ? "AnyDesk ID (user)" : "AnyDesk ID", value: id });
  }
  const primary = readString(record.id);
  if (!rows.length && primary) rows.push({ label: "AnyDesk ID", value: primary });
  return rows;
}

function lastPing(iso: string | null) {
  if (!iso) return "—";
  return `${formatRelativeTime(iso)} · ${formatAbsoluteUtc(iso)} UTC`;
}

function sleepLabel(sleeping: boolean, sleep: HostListItem["sleep"]) {
  if (sleeping && sleep?.until) return `Quiet, ${formatSleepUntil(sleep.until)}`;
  if (sleep?.deferred_reason === "in_flight_job") return "Quiet Mode waits for the current job.";
  if (sleep?.status === "scheduled" && sleep.starts_at) return `Schedule. Next window ${formatAbsoluteUtc(sleep.starts_at)} UTC`;
  return "No";
}

function injectoPresent(injecto: HostListItem["injecto"]) {
  if (!injecto) return "No";
  if (injecto.present || injecto.injecto_version) return "Yes";
  return "No";
}

function nvidiaLabel(host: HostListItem, injecto: HostListItem["injecto"]) {
  if (host.gpu?.labels?.length) return host.gpu.labels.join(", ");
  if (injecto?.nvidia_gpu_count) return `${injecto.nvidia_gpu_count} GPU`;
  return "—";
}

function listText(values: string[] | undefined) {
  const items = (values || []).map((item) => String(item).trim()).filter((item) => item && item !== "unassigned");
  return items.length ? items.join(", ") : "—";
}

function percentText(value: number | null | undefined) {
  return value == null || Number.isNaN(Number(value)) ? "—" : `${value}%`;
}

function memoryText(memory: { used_bytes?: number; total_bytes?: number } | null | undefined) {
  if (!memory?.total_bytes) return "—";
  const used = memory.used_bytes || 0;
  const pct = Math.round((used / memory.total_bytes) * 100);
  return `${pct}% · ${formatBytes(used)} / ${formatBytes(memory.total_bytes)}`;
}

function diskText(disk: { mount?: string; used_bytes?: number; total_bytes?: number }[] | undefined) {
  if (!disk?.length) return "—";
  return disk
    .map((volume) => {
      const pct = volume.total_bytes ? Math.round(((volume.used_bytes || 0) / volume.total_bytes) * 100) : null;
      return `${volume.mount || "disk"}${pct == null ? "" : ` ${pct}%`}`;
    })
    .join(", ");
}

function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  const gib = bytes / (1024 * 1024 * 1024);
  if (gib >= 1) return `${gib.toFixed(1)} GiB`;
  const mib = bytes / (1024 * 1024);
  return `${Math.round(mib)} MiB`;
}

function formatUptime(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  if (days > 0) return `${days}d ${hours}h`;
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

function readString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function readNumber(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function nested(root: Record<string, unknown>, ...keys: string[]) {
  let current: unknown = root;
  for (const key of keys) {
    if (!current || typeof current !== "object") return "";
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}
