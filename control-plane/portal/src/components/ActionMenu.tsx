import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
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
  buttonClassName?: string;
  disabled?: boolean;
};

const MENU_WIDTH = 192;

export function ActionMenu({ items, trigger, className, buttonClassName, disabled }: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) {
      setMenuPos(null);
      return;
    }
    const update = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const menuHeight = menuRef.current?.offsetHeight ?? items.length * 30 + 8;
      let top = rect.bottom + 4;
      if (top + menuHeight > window.innerHeight - 8) {
        top = Math.max(8, rect.top - menuHeight - 4);
      }
      let left = rect.right - MENU_WIDTH;
      left = Math.max(8, Math.min(left, window.innerWidth - MENU_WIDTH - 8));
      setMenuPos({ top, left });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, items.length]);

  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, []);

  const menu =
    open && menuPos
      ? createPortal(
          <div
            ref={menuRef}
            className="fixed z-[200] bg-card border border-border rounded-lg shadow-xl py-1 w-48"
            style={{ top: menuPos.top, left: menuPos.left }}
          >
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
          </div>,
          document.body,
        )
      : null;

  return (
    <div ref={rootRef} className={cn("relative", className)}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          if (disabled) return;
          setOpen((o) => !o);
        }}
        className={cn(
          buttonClassName
            ? "inline-flex items-center justify-center transition-all"
            : "w-6 h-6 flex items-center justify-center rounded hover:bg-muted/60 text-muted-foreground hover:text-foreground transition-all",
          buttonClassName,
          disabled && "cursor-not-allowed",
        )}
        aria-label="Actions"
        aria-expanded={open}
      >
        {trigger ?? <MoreHorizontal className="w-3.5 h-3.5" />}
      </button>
      {menu}
    </div>
  );
}
