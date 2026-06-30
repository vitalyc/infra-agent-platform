import { Download, Loader2 } from "lucide-react";

type LogSidebarDownloadButtonProps = {
  disabled?: boolean;
  loading?: boolean;
  title?: string;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
};

export function LogSidebarDownloadButton({
  disabled,
  loading,
  title = "Download",
  onClick,
}: LogSidebarDownloadButtonProps) {
  return (
    <button
      type="button"
      className="shrink-0 p-1.5 mt-0.5 rounded text-muted-foreground/50 hover:text-foreground hover:bg-white/10 disabled:opacity-30 disabled:cursor-not-allowed"
      title={title}
      aria-label={title}
      disabled={disabled || loading}
      onClick={onClick}
    >
      {loading ? (
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
      ) : (
        <Download className="w-3.5 h-3.5" />
      )}
    </button>
  );
}
