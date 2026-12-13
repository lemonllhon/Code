import type { ReactNode } from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Info } from "lucide-react";
import { cn } from "@/shared/lib/utils.js";

export type SettingsTone = "neutral" | "brand" | "success" | "warning" | "destructive";

const STATUS_BADGE_TONE_CLASSES: Record<SettingsTone, { badge: string; dot: string }> = {
  neutral: {
    badge: "border-border bg-surface text-foreground-subtle",
    dot: "bg-foreground-subtlest",
  },
  brand: {
    badge: "border-brand/30 bg-brand/10 text-brand",
    dot: "bg-brand",
  },
  success: {
    badge: "border-success/25 bg-success/10 text-success",
    dot: "bg-success",
  },
  warning: {
    badge: "border-warning/35 bg-warning/10 text-warning",
    dot: "bg-warning",
  },
  destructive: {
    badge: "border-destructive/30 bg-destructive/10 text-destructive",
    dot: "bg-destructive",
  },
};

/** 设置页统一的语义状态徽章，适配 8 套静态主题与大字号，避免硬编码色板或固定像素高度裁切。 */
export function SettingsStatusBadge({
  tone = "neutral",
  shape = "rounded",
  showDot = false,
  children,
  className,
}: {
  tone?: SettingsTone;
  shape?: "rounded" | "pill";
  showDot?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const styles = STATUS_BADGE_TONE_CLASSES[tone];
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 border px-2 py-0.5 text-ui-xs font-medium whitespace-nowrap",
        shape === "pill" ? "rounded-full" : "rounded-md",
        styles.badge,
        className,
      )}
    >
      {showDot ? (
        <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", styles.dot)} />
      ) : null}
      <span className="inline-flex items-center gap-1">{children}</span>
    </span>
  );
}

/** 设置页分组标题条（语义 h3），统一图标、标题、计数与右侧动作区。 */
export function SettingsSectionHeader({
  icon,
  title,
  description,
  count,
  badge,
  actions,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  count?: number;
  badge?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-3", className)}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          {icon ? (
            <span
              aria-hidden="true"
              className="flex size-5 shrink-0 items-center justify-center text-foreground-subtle [&_svg]:size-4"
            >
              {icon}
            </span>
          ) : null}
          <h3 className="min-w-0 break-words text-ui-base font-medium text-foreground">{title}</h3>
          {typeof count === "number" ? (
            <span className="inline-flex shrink-0 items-center rounded-md border border-border/70 bg-surface px-1.5 py-0.5 text-ui-xs font-normal tabular-nums text-foreground-subtle">
              {count}
            </span>
          ) : null}
          {badge}
        </div>
        {description ? (
          <p className="mt-0.5 text-ui-sm leading-5 text-foreground-subtle">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** 统一设置卡片：card 变体用于顶层（rounded-xl bg-card），inset 变体用于卡片内部嵌套（rounded-lg bg-surface）。 */
export function SettingsSurfaceCard({
  variant = "card",
  icon,
  title,
  description,
  badge,
  action,
  footer,
  padded = true,
  ariaLabel,
  testId,
  className,
  contentClassName,
  children,
}: {
  variant?: "card" | "inset";
  icon?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  badge?: ReactNode;
  action?: ReactNode;
  footer?: ReactNode;
  padded?: boolean;
  ariaLabel?: string;
  testId?: string;
  className?: string;
  contentClassName?: string;
  children: ReactNode;
}) {
  const hasHeader = Boolean(title || description || badge || action);
  return (
    <section
      aria-label={ariaLabel}
      data-testid={testId}
      className={cn(
        "min-w-0 overflow-hidden border",
        variant === "inset"
          ? "rounded-lg border-border/80 bg-surface/45"
          : "rounded-xl border-card-border bg-card",
        className,
      )}
    >
      {hasHeader ? (
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border/70 px-4 py-3">
          <div className="flex min-w-0 flex-1 basis-40 items-start gap-2">
            {icon ? (
              <span
                aria-hidden="true"
                className="mt-0.5 flex size-5 shrink-0 items-center justify-center text-foreground-subtle [&_svg]:size-4"
              >
                {icon}
              </span>
            ) : null}
            <div className="min-w-0 flex-1">
              {title ? (
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="min-w-0 break-words text-ui-base font-medium text-foreground">
                    {title}
                  </h3>
                  {badge}
                </div>
              ) : null}
              {description ? (
                <p className="mt-0.5 text-ui-sm leading-5 text-foreground-subtle">{description}</p>
              ) : null}
            </div>
          </div>
          {action ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>
          ) : null}
        </div>
      ) : null}
      <div className={cn("min-w-0", padded && "p-4", contentClassName)}>{children}</div>
      {footer ? (
        <div className="border-t border-border/70 bg-surface/40 px-4 py-2.5 text-ui-xs text-foreground-subtle">
          {footer}
        </div>
      ) : null}
    </section>
  );
}

export type SettingsNoticeTone = "neutral" | "info" | "success" | "warning" | "destructive";

const NOTICE_TONE_CLASSES: Record<
  SettingsNoticeTone,
  { container: string; icon: string; title: string; body: string }
> = {
  neutral: {
    container: "border-card-border bg-surface/60 text-foreground-subtle",
    icon: "text-foreground-subtle",
    title: "text-foreground",
    body: "text-foreground-subtle",
  },
  info: {
    container: "border-brand/25 bg-brand/8 text-foreground",
    icon: "text-brand",
    title: "text-foreground",
    body: "text-foreground-subtle",
  },
  success: {
    container: "border-success/30 bg-success/10 text-success",
    icon: "text-success",
    title: "text-success",
    body: "text-foreground-subtle",
  },
  warning: {
    container: "border-warning/35 bg-warning/10 text-warning",
    icon: "text-warning",
    title: "text-warning",
    body: "text-foreground-subtle",
  },
  destructive: {
    container: "border-destructive/30 bg-destructive/10 text-destructive",
    icon: "text-destructive",
    title: "text-destructive",
    body: "text-destructive",
  },
};

function renderDefaultNoticeIcon(tone: SettingsNoticeTone) {
  switch (tone) {
    case "success":
      return <CheckCircle2 className="size-4" aria-hidden="true" />;
    case "warning":
      return <AlertTriangle className="size-4" aria-hidden="true" />;
    case "destructive":
      return <AlertCircle className="size-4" aria-hidden="true" />;
    default:
      return <Info className="size-4" aria-hidden="true" />;
  }
}

/** 统一语义提示条，在页面底色与 bg-card 内部均保持清晰边界与多主题可读性。 */
export function SettingsNotice({
  tone = "neutral",
  surface = "card",
  role,
  icon,
  title,
  children,
  action,
  testId,
  className,
}: {
  tone?: SettingsNoticeTone;
  surface?: "card" | "inset";
  role?: "status" | "alert" | "note";
  icon?: ReactNode | false;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  testId?: string;
  className?: string;
}) {
  const styles = NOTICE_TONE_CLASSES[tone];
  const resolvedIcon = icon === false ? null : (icon ?? renderDefaultNoticeIcon(tone));

  return (
    <div
      role={role}
      data-testid={testId}
      className={cn(
        "flex min-w-0 flex-wrap items-start justify-between gap-3 border px-4 py-3 text-ui-sm leading-5",
        surface === "inset" ? "rounded-lg" : "rounded-xl",
        styles.container,
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        {resolvedIcon ? (
          <span className={cn("mt-0.5 shrink-0 [&_svg]:size-4", styles.icon)}>{resolvedIcon}</span>
        ) : null}
        <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
          {title ? <div className={cn("font-medium", styles.title)}>{title}</div> : null}
          {children ? <div className={cn(title ? styles.body : undefined)}>{children}</div> : null}
        </div>
      </div>
      {action ? <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div> : null}
    </div>
  );
}

/** 统一虚线空态/不可用占位容器，区分顶层卡片与卡片内嵌两种层级。 */
export function SettingsEmptyState({
  surface = "card",
  icon,
  title,
  description,
  action,
  role,
  testId,
  className,
}: {
  surface?: "card" | "inset";
  icon?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  role?: "status" | "alert";
  testId?: string;
  className?: string;
}) {
  return (
    <div
      role={role}
      data-testid={testId}
      className={cn(
        "flex min-w-0 flex-col items-center justify-center gap-2 border border-dashed px-5 py-8 text-center",
        surface === "inset"
          ? "rounded-lg border-border bg-surface/40"
          : "rounded-xl border-card-border bg-card",
        className,
      )}
    >
      {icon ? (
        <span
          aria-hidden="true"
          className="flex size-9 items-center justify-center rounded-lg border border-border/70 bg-surface text-foreground-subtle [&_svg]:size-4"
        >
          {icon}
        </span>
      ) : null}
      {title ? <div className="text-ui-base font-medium text-foreground">{title}</div> : null}
      {description ? (
        <p className="max-w-md text-ui-sm leading-5 text-foreground-subtle [overflow-wrap:anywhere]">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-1 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

/** 设置页顶部标题栏：统一分区图标徽标、标题、可选语义徽章与内联拓展区。 */
export function SettingsPageTitleHeader({
  icon,
  title,
  badge,
  extra,
}: {
  icon?: ReactNode;
  title?: ReactNode;
  badge?: ReactNode;
  extra?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        {title ? (
          <div className="flex min-w-0 items-center gap-2.5">
            {icon ? (
              <span
                aria-hidden="true"
                className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-surface text-foreground-subtle [&_svg]:size-4"
              >
                {icon}
              </span>
            ) : null}
            <h2 className="min-w-0 break-words text-ui-xl font-semibold tracking-tight text-foreground">
              {title}
            </h2>
          </div>
        ) : null}
        {badge}
        {extra}
      </div>
    </header>
  );
}
