import type { CSSProperties, ReactNode } from "react";
import type { BundledTheme } from "shiki";
import { CodeBlock } from "@/features/conversation/markdown-elements/code-block.js";
import { Card, CardContent } from "@/components/ui/card.js";
import {
  CODE_PREVIEW_THEME_OPTIONS,
  SETTINGS_PREVIEW_CODE,
} from "@/features/preview/model/codePreviewPreferences.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { cn } from "@/shared/lib/utils.js";

/**
 * Settings 与同级管理页在窗口框架内共享同一内容列。
 * Automations 曾在 shell 与页面内各自居中、加 padding，导致它与 Skills 等
 * Settings 功能的标题起点、顶部基线和内容宽度不一致。
 */
export const SETTINGS_FRAME_CONTENT_CLASSNAME =
  "mx-auto w-full max-w-4xl px-4 pb-8 pt-0 lg:px-8 lg:pb-10";

export function ThemeSelect({
  value,
  onValueChange,
  ariaLabel,
}: {
  value: BundledTheme;
  onValueChange: (value: BundledTheme) => void;
  ariaLabel?: string;
}) {
  return (
    <Select value={value} onValueChange={(nextValue) => onValueChange(nextValue as BundledTheme)}>
      <SelectTrigger
        size="lg"
        aria-label={ariaLabel}
        className="w-full min-w-0 max-w-full justify-between"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {CODE_PREVIEW_THEME_OPTIONS.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function ThemePreviewCard({
  mode,
  title,
  themeName,
  theme,
  isActive,
  showLineNumbers,
  wrapLongLines,
  fontSizePx,
}: {
  mode: "light" | "dark";
  title: string;
  themeName: string;
  theme: BundledTheme;
  isActive: boolean;
  showLineNumbers: boolean;
  wrapLongLines: boolean;
  fontSizePx: number;
}) {
  const { intl } = useLCodeIntl();
  const previewThemeStyle = {
    "--color-background": mode === "light" ? "#f8f8f8" : "#161616",
    "--color-card": mode === "light" ? "#f8f8f8" : "#161616",
    "--color-foreground": mode === "light" ? "#0d0d0d" : "#ffffff",
  } as CSSProperties;

  return (
    <div className="overflow-hidden rounded-lg border border-border/80 bg-surface/35">
      <div className="flex items-center justify-between gap-3 border-b border-border/70 px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="text-ui-base font-medium text-foreground">{title}</div>
          <div className="text-ui-sm text-foreground-subtle">{themeName}</div>
        </div>
        <span
          className={cn(
            "shrink-0 rounded-md border px-2 py-0.5 text-ui-xs font-medium",
            isActive
              ? "border-brand/30 bg-brand/10 text-brand"
              : "border-border bg-surface text-foreground-subtle",
          )}
        >
          {intl.formatMessage({
            id: isActive ? "settings.previewBadge.active" : `settings.previewBadge.${mode}`,
          })}
        </span>
      </div>
      <div className="p-2">
        <CodeBlock
          code={SETTINGS_PREVIEW_CODE}
          language="typescript"
          theme={theme}
          showLineNumbers={showLineNumbers}
          wrapLongLines={wrapLongLines}
          fontSizePx={fontSizePx}
          // Light/Dark Preview 是预览目标主题，不应继承当前应用主题的 background token。
          // CodeBlock 内部会把 @pierre/diffs 背景映射到 card，这里同时固定 background/card。
          className="overflow-hidden rounded-md border border-border/60 bg-background"
          style={previewThemeStyle}
        />
      </div>
    </div>
  );
}

export function SettingsRow({
  label,
  description,
  control,
  detail,
  controlLayout = "default",
}: {
  label: ReactNode;
  description?: ReactNode;
  control: ReactNode;
  detail?: ReactNode;
  controlLayout?: "default" | "wide";
}) {
  return (
    <div className="min-w-0 border-t border-border/70 px-4 py-3.5 first:border-t-0">
      <div
        className={cn(
          // 手机还要扣除导航 rail；固定控件列会把说明挤成一字一行，md 起才恢复既有双列。
          "grid min-w-0 grid-cols-1 items-center gap-3 md:gap-4",
          controlLayout === "wide"
            ? "md:grid-cols-[minmax(0,1fr)_280px]"
            : "md:grid-cols-[minmax(0,1fr)_192px]",
        )}
      >
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <div className="text-ui-base font-medium text-foreground">{label}</div>
          {description ? (
            <div className="mt-0.5 text-ui-sm leading-5 text-foreground-subtle">{description}</div>
          ) : null}
        </div>
        <div
          className={cn(
            "flex w-full min-w-0 max-w-full flex-wrap items-center justify-start gap-2 [overflow-wrap:anywhere] md:flex-nowrap md:justify-end",
            // control 包含定宽 Select 和嵌套按钮组；仅窄屏约束真实控件，不裁切焦点或 Portal 菜单。
            "max-md:[&>*]:min-w-0 max-md:[&>*]:max-w-full max-md:[&_.flex:has(>[data-slot=button])]:flex-wrap max-md:[&_[data-slot=button]]:h-auto max-md:[&_[data-slot=button]]:min-h-8 max-md:[&_[data-slot=button]]:max-w-full max-md:[&_[data-slot=button]]:whitespace-normal",
          )}
        >
          {controlLayout === "wide" ? detail : null}
          {control}
        </div>
      </div>
      {detail && controlLayout !== "wide" ? (
        <div className="mt-3 min-w-0 max-w-full [overflow-wrap:anywhere]">{detail}</div>
      ) : null}
    </div>
  );
}

export function SettingsGroupCard({
  icon,
  title,
  description,
  badge,
  action,
  footer,
  className,
  testId,
  children,
}: {
  icon?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  badge?: ReactNode;
  action?: ReactNode;
  footer?: ReactNode;
  className?: string;
  testId?: string;
  children: ReactNode;
}) {
  const hasHeader = Boolean(title || description || badge || action);
  return (
    <Card
      data-testid={testId}
      className={cn(
        "overflow-hidden rounded-xl border border-card-border bg-card py-0 shadow-none",
        className,
      )}
    >
      {hasHeader ? (
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border/70 bg-surface/35 px-4 py-3">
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
      <CardContent className="space-y-0 px-0">{children}</CardContent>
      {footer ? (
        <div className="border-t border-border/70 bg-surface/40 px-4 py-2.5 text-ui-xs text-foreground-subtle">
          {footer}
        </div>
      ) : null}
    </Card>
  );
}

export function SettingsBadge({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-md border border-border bg-surface px-2 py-0.5 text-ui-xs font-medium text-foreground-subtle",
        className,
      )}
    >
      {children}
    </span>
  );
}

export function getThemeOptionLabel(value: BundledTheme): string {
  return CODE_PREVIEW_THEME_OPTIONS.find((option) => option.value === value)?.label ?? value;
}
