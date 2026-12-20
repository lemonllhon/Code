import { MessagesSquare } from "lucide-react";
import { cn } from "@/shared/lib/utils.js";

const COLOR_STYLES: Record<string, string> = {
  blue: "bg-blue-600/85 text-white",
  emerald: "bg-emerald-600/85 text-white",
  cyan: "bg-sky-600/85 text-white",
  orange: "bg-amber-600/85 text-white",
  purple: "bg-violet-600/85 text-white",
  pink: "bg-pink-600/85 text-white",
  rose: "bg-rose-600/85 text-white",
  amber: "bg-amber-600/85 text-white",
  indigo: "bg-indigo-600/85 text-white",
  slate: "bg-slate-600/85 text-white",
};

export function memberColorClass(color?: string): string {
  return COLOR_STYLES[color ?? "blue"] ?? COLOR_STYLES.blue!;
}

export function TeamMemberAvatar({
  avatar,
  color,
  size = "md",
  className,
}: {
  avatar: string;
  color?: string;
  size?: "xs" | "sm" | "md";
  className?: string;
}) {
  const sizeClass =
    size === "xs" ? "size-5 text-ui-xs" : size === "sm" ? "size-6 text-ui-xs" : "size-8 text-ui-sm";
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full font-medium select-none",
        sizeClass,
        memberColorClass(color),
        className,
      )}
    >
      {avatar.slice(0, 1)}
    </span>
  );
}

/**
 * 群聊视觉标识：
 * - `sm`（侧栏行与顶栏紧凑头）：与侧栏任务视觉同风格的精致圆角矢量群聊图标，避免把文字挤进 9px 小方格；
 * - `md`（工作台大卡片）：柔和边框矢量群徽章 + 成员叠层小圆点，清爽辨识不花哨。
 */
export function TeamChatAvatarMosaic({
  members,
  size = "sm",
  statusTone,
  className,
}: {
  members: ReadonlyArray<{ avatar: string; color?: string }>;
  size?: "sm" | "md";
  statusTone?: "running" | "paused" | "approval" | "idle";
  className?: string;
}) {
  if (size === "sm") {
    const dotClass =
      statusTone === "running"
        ? "bg-emerald-500"
        : statusTone === "paused"
          ? "bg-amber-500"
          : statusTone === "approval"
            ? "bg-red-500"
            : null;
    return (
      <span
        className={cn(
          "relative inline-flex size-5 shrink-0 items-center justify-center rounded-md border border-border/60 bg-surface-subtle/80 text-foreground-subtle select-none",
          className,
        )}
      >
        <MessagesSquare className="size-3" />
        {dotClass ? (
          <span
            className={cn(
              "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-background",
              dotClass,
            )}
          />
        ) : null}
      </span>
    );
  }

  const visible = members.slice(0, 3);
  return (
    <span className={cn("inline-flex shrink-0 items-center -space-x-1.5 select-none", className)}>
      {visible.length > 0 ? (
        visible.map((cell, idx) => (
          <span
            key={idx}
            className={cn(
              "inline-flex size-6 items-center justify-center rounded-full text-ui-xs font-medium ring-2 ring-background",
              memberColorClass(cell.color),
            )}
          >
            {cell.avatar.slice(0, 1)}
          </span>
        ))
      ) : (
        <span className="inline-flex size-7 items-center justify-center rounded-lg border border-border/70 bg-surface-subtle text-foreground-subtle">
          <MessagesSquare className="size-3.5" />
        </span>
      )}
    </span>
  );
}
