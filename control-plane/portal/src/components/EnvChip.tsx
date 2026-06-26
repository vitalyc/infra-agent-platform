import { envBadgeClassName } from "../lib/envUi";
import { cn } from "../lib/statusUi";

export function EnvChip({ env }: { env: string }) {
  return (
    <span className={cn("inline-block px-1.5 py-0.5 rounded text-[10px] font-mono border", envBadgeClassName(env))}>
      {env}
    </span>
  );
}
