import { cn, dualTheme } from "../lib/statusUi";
import { envFilterChipColors } from "../lib/envUi";

const PRODUCT_CHIP_COLORS: Record<string, { text: string; activeBg: string; activeBorder: string; activeText: string }> = {
  unassigned: {
    text: dualTheme("text-slate-600", "dark:text-slate-400"),
    activeBg: dualTheme("bg-slate-100", "dark:bg-slate-800/70"),
    activeBorder: dualTheme("border-slate-400", "dark:border-slate-600/60"),
    activeText: dualTheme("text-slate-800", "dark:text-slate-200"),
  },
  renderbox: {
    text: dualTheme("text-emerald-700", "dark:text-emerald-400"),
    activeBg: dualTheme("bg-emerald-100", "dark:bg-emerald-950/70"),
    activeBorder: dualTheme("border-emerald-400", "dark:border-emerald-600/60"),
    activeText: dualTheme("text-emerald-900", "dark:text-emerald-200"),
  },
  core: {
    text: dualTheme("text-blue-700", "dark:text-blue-400"),
    activeBg: dualTheme("bg-blue-100", "dark:bg-blue-950/70"),
    activeBorder: dualTheme("border-blue-400", "dark:border-blue-600/60"),
    activeText: dualTheme("text-blue-900", "dark:text-blue-200"),
  },
  dtcad: {
    text: dualTheme("text-amber-700", "dark:text-amber-400"),
    activeBg: dualTheme("bg-amber-100", "dark:bg-amber-950/70"),
    activeBorder: dualTheme("border-amber-400", "dark:border-amber-600/60"),
    activeText: dualTheme("text-amber-900", "dark:text-amber-200"),
  },
  highlights: {
    text: dualTheme("text-pink-700", "dark:text-pink-400"),
    activeBg: dualTheme("bg-pink-100", "dark:bg-pink-950/70"),
    activeBorder: dualTheme("border-pink-400", "dark:border-pink-600/60"),
    activeText: dualTheme("text-pink-900", "dark:text-pink-200"),
  },
  reports: {
    text: dualTheme("text-teal-700", "dark:text-teal-400"),
    activeBg: dualTheme("bg-teal-100", "dark:bg-teal-950/70"),
    activeBorder: dualTheme("border-teal-400", "dark:border-teal-600/60"),
    activeText: dualTheme("text-teal-900", "dark:text-teal-200"),
  },
};

function ChipRow({
  label,
  options,
  selected,
  onToggle,
  onAll,
  chipColors,
}: {
  label: string;
  options: string[];
  selected: Set<string>;
  onToggle: (v: string) => void;
  onAll: () => void;
  chipColors?: (opt: string) => { text: string; activeBg: string; activeBorder: string; activeText: string };
}) {
  return (
    <div className="flex items-center gap-2 flex-wrap">
      <span className="text-xs text-muted-foreground w-20 shrink-0">{label}:</span>
      <button
        type="button"
        onClick={onAll}
        className={cn(
          "px-2.5 py-0.5 rounded text-xs font-medium border transition-all",
          selected.size === 0
            ? "bg-foreground/10 border-foreground/20 text-foreground"
            : "bg-transparent border-border/60 text-muted-foreground hover:text-foreground",
        )}
      >
        all
      </button>
      {options.map((opt) => {
        const active = selected.has(opt);
        const c = chipColors ? chipColors(opt) : PRODUCT_CHIP_COLORS[opt];
        return (
          <button
            key={opt}
            type="button"
            onClick={() => onToggle(opt)}
            className={cn(
              "px-2.5 py-0.5 rounded text-xs font-medium border transition-all",
              active
                ? `${c?.activeBg ?? "bg-muted"} ${c?.activeBorder ?? "border-border"} ${c?.activeText ?? "text-foreground"}`
                : `bg-transparent border-border/50 ${c?.text ?? "text-muted-foreground"} hover:border-border`,
            )}
          >
            {opt}
          </button>
        );
      })}
    </div>
  );
}

type GlobalFiltersProps = {
  envOptions: string[];
  productOptions: string[];
  selectedEnvs: Set<string>;
  selectedProducts: Set<string>;
  onEnvToggle: (v: string) => void;
  onEnvAll: () => void;
  onProductToggle: (v: string) => void;
  onProductAll: () => void;
  embedded?: boolean;
};

export function GlobalFilters({
  envOptions,
  productOptions,
  selectedEnvs,
  selectedProducts,
  onEnvToggle,
  onEnvAll,
  onProductToggle,
  onProductAll,
  embedded = false,
}: GlobalFiltersProps) {
  if (!envOptions.length && !productOptions.length) return null;

  return (
    <div className={embedded ? "flex flex-col gap-1.5" : "px-5 py-2.5 border-b border-border bg-card/30 flex flex-col gap-1.5 shrink-0"}>
      {envOptions.length > 0 && (
        <ChipRow label="Environment" options={envOptions} selected={selectedEnvs} onToggle={onEnvToggle} onAll={onEnvAll} chipColors={envFilterChipColors} />
      )}
      {productOptions.length > 0 && (
        <ChipRow label="Product" options={productOptions} selected={selectedProducts} onToggle={onProductToggle} onAll={onProductAll} />
      )}
    </div>
  );
}
