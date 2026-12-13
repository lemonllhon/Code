// 通用状态圆点：tone 映射语义状态色，spinning 用旋转 loader。复用于设置页多处状态指示
// (McpServerList 的连接态、Computer Use 的权限 / Helper 运行态、远程配对态)，统一适配 8 套主题。
import { CircleIcon, Loader2Icon } from "lucide-react";
import { cn } from "@/shared/lib/utils.js";

export type StatusDotTone = "green" | "amber" | "red" | "muted" | "subtle";

const TONE_CLASS: Record<StatusDotTone, string> = {
  green: "text-success",
  amber: "text-warning",
  red: "text-destructive",
  muted: "text-foreground-subtlest",
  subtle: "text-foreground-subtle",
};

export function StatusDot({
  tone,
  spinning,
  className,
}: {
  tone: StatusDotTone;
  spinning?: boolean;
  className?: string;
}) {
  const color = TONE_CLASS[tone];
  if (spinning) {
    return (
      <Loader2Icon
        aria-hidden="true"
        className={cn("size-3 shrink-0 animate-spin", color, className)}
      />
    );
  }
  return (
    <CircleIcon
      aria-hidden="true"
      className={cn("size-2 shrink-0 fill-current", color, className)}
    />
  );
}
