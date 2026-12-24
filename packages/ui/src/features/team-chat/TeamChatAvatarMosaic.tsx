import {
  ClipboardList,
  Crown,
  Database,
  FlaskConical,
  LayoutTemplate,
  MessagesSquare,
  Network,
  Palette,
  PenTool,
  Server,
  ShieldCheck,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import type { TeamMember } from "@lcode/shared";
import { cn } from "@/shared/lib/utils.js";

/**
 * 柔和的语义色调徽章：融入暖色浅底与深色主题，避免高饱和纯色圆点与界面冲突。
 */
const COLOR_STYLES: Record<string, string> = {
  blue: "bg-indigo-500/12 text-indigo-700 ring-indigo-500/20 dark:bg-indigo-400/15 dark:text-indigo-300 dark:ring-indigo-400/25",
  emerald:
    "bg-emerald-500/12 text-emerald-700 ring-emerald-500/20 dark:bg-emerald-400/15 dark:text-emerald-300 dark:ring-emerald-400/25",
  cyan: "bg-sky-500/12 text-sky-700 ring-sky-500/20 dark:bg-sky-400/15 dark:text-sky-300 dark:ring-sky-400/25",
  orange:
    "bg-amber-600/12 text-amber-800 ring-amber-600/20 dark:bg-amber-400/15 dark:text-amber-300 dark:ring-amber-400/25",
  purple:
    "bg-violet-500/12 text-violet-700 ring-violet-500/20 dark:bg-violet-400/15 dark:text-violet-300 dark:ring-violet-400/25",
  pink: "bg-rose-500/12 text-rose-700 ring-rose-500/20 dark:bg-rose-400/15 dark:text-rose-300 dark:ring-rose-400/25",
  rose: "bg-rose-500/12 text-rose-700 ring-rose-500/20 dark:bg-rose-400/15 dark:text-rose-300 dark:ring-rose-400/25",
  amber:
    "bg-amber-500/14 text-amber-800 ring-amber-600/20 dark:bg-amber-400/15 dark:text-amber-300 dark:ring-amber-400/25",
  indigo:
    "bg-indigo-500/12 text-indigo-700 ring-indigo-500/20 dark:bg-indigo-400/15 dark:text-indigo-300 dark:ring-indigo-400/25",
  slate:
    "bg-stone-500/12 text-stone-700 ring-stone-500/20 dark:bg-stone-400/15 dark:text-stone-300 dark:ring-stone-400/25",
};

const ROLE_ICONS: Readonly<Record<string, LucideIcon>> = {
  chief: Crown,
  architect: Network,
  backend: Server,
  frontend: LayoutTemplate,
  reviewer: ShieldCheck,
  tester: FlaskConical,
  ui_designer: Palette,
  database: Database,
  devops: Terminal,
  product_manager: ClipboardList,
  writer: PenTool,
};

const AVATAR_CHAR_ICONS: Readonly<Record<string, LucideIcon>> = {
  C: Crown,
  架: Network,
  后: Server,
  前: LayoutTemplate,
  审: ShieldCheck,
  测: FlaskConical,
  设: Palette,
  库: Database,
  运: Terminal,
  产: ClipboardList,
  写: PenTool,
};

const ROLE_DEFAULT_COLORS: Readonly<Record<string, string>> = {
  chief: "amber",
  architect: "purple",
  backend: "emerald",
  frontend: "cyan",
  reviewer: "orange",
  tester: "pink",
  ui_designer: "rose",
  database: "indigo",
  devops: "slate",
  product_manager: "blue",
  writer: "slate",
};

export function memberColorClass(color?: string, roleName?: string): string {
  const key = color || (roleName ? ROLE_DEFAULT_COLORS[roleName] : undefined) || "slate";
  return COLOR_STYLES[key] ?? COLOR_STYLES.slate!;
}

export function resolveTeamRoleIcon(roleName?: string, avatar?: string): LucideIcon | null {
  if (roleName && Object.hasOwn(ROLE_ICONS, roleName)) return ROLE_ICONS[roleName]!;
  if (avatar && Object.hasOwn(AVATAR_CHAR_ICONS, avatar)) return AVATAR_CHAR_ICONS[avatar]!;
  return null;
}

const MEMBER_STATUS_DOT: Readonly<Partial<Record<TeamMember["status"], string>>> = {
  working: "bg-emerald-500 animate-pulse",
  rate_limited: "bg-amber-500",
  awaiting_approval: "bg-red-500",
  paused: "bg-amber-500",
  failed: "bg-red-500",
};

export function TeamMemberAvatar({
  avatar,
  color,
  roleName,
  status,
  size = "md",
  className,
}: {
  avatar: string;
  color?: string;
  roleName?: string;
  status?: TeamMember["status"];
  size?: "xs" | "sm" | "md";
  className?: string;
}) {
  const Icon = resolveTeamRoleIcon(roleName, avatar);
  const sizeClass =
    size === "xs"
      ? "size-5 rounded-md text-[10px]"
      : size === "sm"
        ? "size-7 rounded-lg text-ui-xs"
        : "size-8 rounded-lg text-ui-sm";
  const iconClass = size === "xs" ? "size-3" : size === "sm" ? "size-3.5" : "size-4";
  const dotClass = status ? MEMBER_STATUS_DOT[status] : undefined;
  // 保持 Chief 与内置角色拥有统一克制的色调层级（若调用方传了旧的默认蓝色给 Chief，仍渲染温和琥珀色）。
  const resolvedColor =
    roleName === "chief" && (!color || color === "blue")
      ? "amber"
      : avatar === "C" && (!color || color === "blue")
        ? "amber"
        : color;

  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center font-medium ring-1 ring-inset select-none",
        sizeClass,
        memberColorClass(resolvedColor, roleName),
        className,
      )}
    >
      {Icon ? <Icon className={iconClass} strokeWidth={1.9} /> : avatar.slice(0, 1)}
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

/**
 * 群聊视觉标识：
 * - `sm`（侧栏行与顶栏紧凑头）：与侧栏任务视觉同风格的精致圆角矢量群聊图标，避免把文字挤进 9px 小方格；
 * - `md`（工作台大卡片）：叠层柔和角色图标徽章，清爽辨识不花哨。
 */
export function TeamChatAvatarMosaic({
  members,
  size = "sm",
  statusTone,
  className,
}: {
  members: ReadonlyArray<{ avatar: string; color?: string; roleName?: string }>;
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
          <TeamMemberAvatar
            key={idx}
            avatar={cell.avatar}
            color={cell.color}
            roleName={cell.roleName}
            size="sm"
            className="rounded-full ring-2 ring-background"
          />
        ))
      ) : (
        <span className="inline-flex size-7 items-center justify-center rounded-lg border border-border/70 bg-surface-subtle text-foreground-subtle">
          <MessagesSquare className="size-3.5" />
        </span>
      )}
    </span>
  );
}
