import type { ReactNode } from "react";
import { formatRelativeTime } from "../../lib/hostUi";
import { cn, metricBarColor, statusBadgeClass, statusDotClass, statusLabel } from "../../lib/statusUi";

type PageHeaderProps = {
  title: string;
  description?: string;
  actions?: ReactNode;
};

export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
      <div>
        <h1 className="text-lg font-semibold text-foreground tracking-tight">{title}</h1>
        {description ? <p className="text-sm text-muted-foreground mt-0.5">{description}</p> : null}
      </div>
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}

type StatusBadgeProps = {
  status: string;
  className?: string;
  stale?: boolean;
  raw?: boolean;
};

export function StatusBadge({ status, className, stale, raw }: StatusBadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono font-medium border uppercase",
        statusBadgeClass(status),
        className,
      )}
    >
      <span className={cn("w-1.5 h-1.5 rounded-full shrink-0", statusDotClass(status))} />
      {raw ? status : statusLabel(status)}
      {stale ? " · stale" : ""}
    </span>
  );
}

type MetricBarProps = {
  value: number | null | undefined;
  warn?: number;
  crit?: number;
  className?: string;
};

export function MetricBar({ value, warn = 70, crit = 90, className }: MetricBarProps) {
  const v = value != null && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null;
  if (v == null) return <span className="text-muted-foreground/30 text-xs font-mono">—</span>;
  return (
    <div className={cn("flex items-center gap-2 min-w-[88px]", className)}>
      <div className="w-14 h-1.5 bg-foreground/10 rounded-full overflow-hidden">
        <div className={cn("h-full rounded-full", metricBarColor(v, warn, crit))} style={{ width: `${v}%` }} />
      </div>
      <span className="text-[11px] font-mono tabular-nums text-muted-foreground w-7">{v}%</span>
    </div>
  );
}

type PeakMetricBarProps = {
  current: number | null;
  peak?: number | null;
  peakAt?: string | null;
  warn?: number;
  crit?: number;
};

export function PeakMetricBar({ current, peak, peakAt, warn = 75, crit = 90 }: PeakMetricBarProps) {
  const cur = current != null && Number.isFinite(current) ? Math.max(0, Math.min(100, current)) : null;
  const hasPeak = peak != null && Number.isFinite(peak);
  const pk = hasPeak ? Math.max(0, Math.min(100, peak)) : null;
  if (cur == null) return <span className="text-xs font-mono text-muted-foreground/30">—</span>;

  const barColor = metricBarColor(cur, warn, crit);
  const curText = cur >= crit ? "text-red-400" : cur >= warn ? "text-amber-400" : "text-foreground";
  const pkVal = pk ?? cur;
  const pkText = pkVal >= crit ? "text-red-400/70" : pkVal >= warn ? "text-amber-400/70" : "text-muted-foreground/50";
  const showPeakMarker = pk != null && pk > cur;
  const showPeakLine = pk != null;
  const peakAgo = peakAt ? formatRelativeTime(peakAt) : null;

  return (
    <div className="flex items-center gap-2" title={peakAt ? `Peak at ${peakAt}` : undefined}>
      <div className="relative w-14 h-1.5 bg-foreground/10 rounded-full overflow-visible shrink-0">
        <div className={cn("absolute left-0 top-0 h-full rounded-full", barColor)} style={{ width: `${cur}%` }} />
        {showPeakMarker && (
          <div className="absolute top-[-1px] w-px h-[calc(100%+2px)] bg-foreground/40" style={{ left: `${pk}%` }} />
        )}
      </div>
      <div className="flex flex-col leading-none gap-0.5">
        <span className={cn("text-[11px] font-mono tabular-nums", curText)}>{cur}%</span>
        {showPeakLine && (
          <span className={cn("text-[10px] font-mono tabular-nums", pkText)}>
            {pk}%{peakAgo && peakAgo !== "—" ? ` · ${peakAgo}` : ""}
          </span>
        )}
      </div>
    </div>
  );
}

export function SummaryChip({ label, value, valueClassName }: { label: string; value: number; valueClassName?: string }) {
  return (
    <div className="flex items-center gap-1.5 bg-card border border-border rounded-md px-3 py-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={cn("text-sm font-semibold font-mono tabular-nums", valueClassName ?? "text-foreground")}>{value}</span>
    </div>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder = "Search…",
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
}) {
  return (
    <div className={cn("relative", className ?? "w-52")}>
      <svg
        className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground/50 pointer-events-none"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <circle cx="11" cy="11" r="8" />
        <path d="m21 21-4.3-4.3" />
      </svg>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={cn(inputClassName(), "pl-8 pr-3 py-1.5 w-full")}
      />
    </div>
  );
}

export function TableTh({ children, className }: { children?: ReactNode; className?: string }) {
  return (
    <th
      className={cn(
        "px-3 py-2.5 text-left text-[10px] font-mono font-medium uppercase tracking-wider text-muted-foreground/70 whitespace-nowrap",
        className,
      )}
    >
      {children}
    </th>
  );
}

export function TableTd({ children, className }: { children: ReactNode; className?: string }) {
  return <td className={cn("px-3 py-2.5 text-sm", className)}>{children}</td>;
}

export function DataTableShell({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("rounded-lg border border-border bg-card overflow-hidden", className)}>{children}</div>
  );
}

export function inputClassName(extra?: string) {
  return cn(
    "bg-muted/40 border border-border rounded-md text-sm text-foreground placeholder:text-muted-foreground/40",
    "focus:outline-none focus:ring-1 focus:ring-ring focus:border-primary/50 transition-colors",
    extra,
  );
}

export function btnGhostClassName(extra?: string) {
  return cn(
    "inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs border border-border",
    "bg-muted/40 text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-all",
    extra,
  );
}

export function btnPrimaryClassName(extra?: string) {
  return cn(
    "inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium",
    "bg-primary/15 text-primary border border-primary/30 hover:bg-primary/25 transition-all",
    extra,
  );
}

type PortalModalProps = {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  size?: "md" | "lg" | "xl";
  /** Stretch to the viewport max height so inner panes can flex instead of a nested max-h box. */
  fill?: boolean;
  footer?: ReactNode;
};

export function PortalModal({ title, description, onClose, children, size = "md", fill = false, footer }: PortalModalProps) {
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-[100]" onClick={onClose}>
      <div
        className={cn(
          "bg-card border border-border rounded-lg w-full shadow-xl flex flex-col max-h-[90vh]",
          fill && "h-[90vh]",
          size === "xl" ? "max-w-4xl" : size === "lg" ? "max-w-2xl" : "max-w-md",
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-border shrink-0">
          <div className="min-w-0 pr-4">
            <h2 className="text-sm font-medium text-foreground">{title}</h2>
            {description ? (
              <p className="text-xs text-muted-foreground leading-relaxed mt-0.5">{description}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground text-lg leading-none px-1 shrink-0"
            aria-label="Close"
          >
            ×
          </button>
        </div>
        <div
          className={cn(
            "flex-1 min-h-0",
            fill ? "flex flex-col overflow-hidden p-0" : "px-4 py-3 overflow-y-auto",
          )}
        >
          {children}
        </div>
        {footer ? <div className="px-4 py-3 border-t border-border shrink-0 flex justify-end gap-2">{footer}</div> : null}
      </div>
    </div>
  );
}
