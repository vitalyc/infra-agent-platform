import { ExternalLink } from "lucide-react";
import type { ServiceLink } from "../api/client";

const linkTextClass = "font-mono text-[10px] text-blue-400 hover:text-blue-300";
const emptyClass = "font-mono text-[10px] text-muted-foreground/50";

type ServiceLinksProps = {
  links: ServiceLink[];
};

export function ServiceLinks({ links }: ServiceLinksProps) {
  if (!links.length) return <span className={emptyClass}>—</span>;

  return (
    <div className="flex flex-col gap-1 max-w-[140px]">
      {links.map((link, i) => (
        <a
          key={`${link.url}-${i}`}
          href={link.url}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          title={link.label || link.url}
          className={`inline-flex items-center gap-1 transition-colors hover:underline truncate ${linkTextClass}`}
        >
          <span className="truncate">{link.label || "link"}</span>
          <ExternalLink className="w-2 h-2 opacity-60 shrink-0" />
        </a>
      ))}
    </div>
  );
}
