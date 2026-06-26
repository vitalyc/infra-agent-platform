import { useEffect, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { cn } from "../lib/statusUi";

export type ActionMenuItem = {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  title?: string;
  onClick?: () => void;
};

type ActionMenuProps = {
  items: ActionMenuItem[];
  trigger?: ReactNode;
  className?: string;
};

export function ActionMenu({ items, trigger, className }: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, []);

  return (
    <div ref={ref} className={cn("relative", className)}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        className="w-6 h-6 flex items-center justify-center rounded hover:bg-muted/60 text-muted-foreground hover:text-foreground transition-all"
        aria-label="Actions"
      >
        {trigger ?? <MoreHorizontal className="w-3.5 h-3.5" />}
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 z-50 bg-card border border-border rounded-lg shadow-xl py-1 w-48">
          {items.map((item, i) => (
            <button
              key={i}
              type="button"
              disabled={item.disabled}
              title={item.title}
              onClick={(e) => {
                e.stopPropagation();
                if (item.disabled) return;
                item.onClick?.();
                setOpen(false);
              }}
              className={cn(
                "w-full text-left px-3 py-1.5 text-xs transition-colors",
                item.disabled
                  ? "text-muted-foreground/40 cursor-not-allowed"
                  : item.danger
                    ? "text-red-400 hover:bg-muted/40 hover:text-red-300"
                    : "text-foreground hover:bg-muted/40",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
