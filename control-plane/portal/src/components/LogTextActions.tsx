import { useState } from "react";
import { Check, Copy, Save } from "lucide-react";
import { copyTextToClipboard } from "../lib/copyText";
import { cn } from "../lib/statusUi";

type LogTextActionsProps = {
  text: string;
  filename: string;
  className?: string;
};

const iconBtnClass =
  "p-1 rounded text-muted-foreground/50 hover:text-foreground hover:bg-white/10 transition-colors disabled:opacity-30 disabled:cursor-not-allowed";

export function LogTextActions({ text, filename, className }: LogTextActionsProps) {
  const [copied, setCopied] = useState(false);
  const hasText = Boolean(text.trim());

  async function handleCopy() {
    if (!hasText) return;
    try {
      await copyTextToClipboard(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard failures
    }
  }

  function handleSave() {
    if (!hasText) return;
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className={cn("flex items-center gap-0.5", className)}>
      <button
        type="button"
        className={iconBtnClass}
        title={copied ? "Copied!" : "Copy log"}
        aria-label={copied ? "Copied" : "Copy log"}
        disabled={!hasText}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void handleCopy()}
      >
        {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
      </button>
      <button
        type="button"
        className={iconBtnClass}
        title="Save log"
        aria-label="Save log"
        disabled={!hasText}
        onClick={handleSave}
      >
        <Save className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
