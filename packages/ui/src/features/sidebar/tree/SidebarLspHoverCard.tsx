import { useCallback, useEffect, useRef, useState } from "react";
import { CodeXml, Settings2 } from "lucide-react";
import type { LspSettingsFailure, LspWorkspaceStatus } from "@lcode/shared";
import { Switch } from "@/components/ui/switch.js";
import { TooltipContent } from "@/components/ui/tooltip.js";
import type { lspProjectMembers } from "@/shared/hooks/useLspWorkspaceStatuses.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getPathLeaf } from "@/shared/lib/path.js";

export const SIDEBAR_LSP_SLOT_ATTR = "data-sidebar-lsp-slot";

export type SidebarLspVisualState = "running" | "authorized" | "partial" | "inactive";

export function isSidebarLspSlotTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(`[${SIDEBAR_LSP_SLOT_ATTR}]`));
}

export function useSidebarLspTooltipOpen(
  onOpenChange?: (open: boolean) => void,
  onClose?: () => void,
) {
  const [open, setOpen] = useState(false);
  const openRef = useRef(false);
  const onOpenChangeRef = useRef(onOpenChange);
  const onCloseRef = useRef(onClose);
  onOpenChangeRef.current = onOpenChange;
  onCloseRef.current = onClose;

  const updateOpen = useCallback((nextOpen: boolean) => {
    const wasOpen = openRef.current;
    openRef.current = nextOpen;
    // 原因：程序化展开受控 Tooltip（如写入失败反馈）不经由 Radix onChange，不会关闭相邻按钮的提示气泡；
    // 修复依据：由关闭切到打开前先派发 tooltip.open，避免相邻气泡（如「更多」）与语言服务器浮层同时滞留。
    if (nextOpen && !wasOpen && typeof document !== "undefined") {
      document.dispatchEvent(new CustomEvent("tooltip.open"));
    }
    setOpen(nextOpen);
    onOpenChangeRef.current?.(nextOpen);
  }, []);

  useEffect(() => () => onOpenChangeRef.current?.(false), []);

  // 原因：相邻按钮的提示气泡在退场动画期间仍占着 Radix DismissableLayer 顶层，会截走首次 Escape；
  // 修复依据：浮层打开时在捕获阶段监听 Escape（不阻断传播），保证单次按键立即收起浮层并清空反馈。
  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      openRef.current = false;
      setOpen(false);
      onCloseRef.current?.();
      onOpenChangeRef.current?.(false);
    };
    document.addEventListener("keydown", handleEscape, { capture: true });
    return () => document.removeEventListener("keydown", handleEscape, { capture: true });
  }, [open]);

  return { open, updateOpen };
}

export function SidebarLspIconGraphic({ visualState }: { visualState: SidebarLspVisualState }) {
  return (
    <>
      <CodeXml aria-hidden className="size-3.5" strokeWidth={2} />
      {visualState === "running" ? (
        <span
          aria-hidden
          className="absolute right-0.5 bottom-0.5 size-1.5 rounded-full bg-success"
        />
      ) : visualState === "authorized" ? (
        <span
          aria-hidden
          className="absolute right-0.5 bottom-0.5 size-1.5 rounded-full bg-brand"
        />
      ) : visualState === "partial" ? (
        <span
          aria-hidden
          className="absolute right-0.5 bottom-0.5 size-1.5 rounded-full border border-warning bg-sidebar"
        />
      ) : null}
    </>
  );
}

export type SidebarLspMemberRow = {
  member: ReturnType<typeof lspProjectMembers>[number];
  status: LspWorkspaceStatus | undefined;
};

export type ToggleableMemberRow = {
  member: ReturnType<typeof lspProjectMembers>[number];
  status: LspWorkspaceStatus & { root: string; trusted: boolean };
};

export type SidebarLspWriteFeedback =
  | {
      kind: "failed";
      reason?: LspSettingsFailure;
      memberLabel?: string;
    }
  | {
      kind: "partial";
      reason?: LspSettingsFailure;
      succeeded: number;
      total: number;
      failedMemberLabel: string;
    };

export function isToggleableMemberRow(row: SidebarLspMemberRow): row is ToggleableMemberRow {
  return Boolean(!row.member.remote && row.status?.root && row.status.trusted !== undefined);
}

function runtimeLabel(status?: LspWorkspaceStatus) {
  if (status?.running === true) return "settings.lsp.running";
  if (status?.running !== false) return "settings.lsp.unknown";
  if (status.enabled === false) return "settings.lsp.disabled";
  return status.enabled && status.trusted ? "settings.lsp.standby" : "settings.lsp.notRunning";
}

export function SidebarLspHoverCard({
  title,
  rows,
  localCount,
  activeAuthorizedCount,
  hasLocalMember,
  canToggle,
  canWriteSettings,
  currentlyAuthorized,
  toggling,
  feedback,
  onToggleAll,
  onToggleSingleMember,
  onOpenSettings,
}: {
  title: string;
  rows: readonly SidebarLspMemberRow[];
  localCount: number;
  activeAuthorizedCount: number;
  hasLocalMember: boolean;
  canToggle: boolean;
  canWriteSettings: boolean;
  currentlyAuthorized: boolean;
  toggling: boolean;
  feedback: SidebarLspWriteFeedback | null;
  onToggleAll: () => void;
  onToggleSingleMember: (
    workspacePath: string,
    status: LspWorkspaceStatus & { root: string; trusted: boolean },
    nextEnabled: boolean,
    memberLabel: string,
  ) => void;
  onOpenSettings: () => void;
}) {
  const { intl } = useLCodeIntl();
  const feedbackReason = feedback?.reason
    ? intl.formatMessage({ id: `settings.lsp.${feedback.reason}` })
    : intl.formatMessage({ id: "settings.lsp.sidebarWriteUnknownError" });
  const feedbackText = feedback
    ? feedback.kind === "partial"
      ? intl.formatMessage(
          { id: "settings.lsp.sidebarBatchPartial" },
          {
            succeeded: feedback.succeeded,
            total: feedback.total,
            member: feedback.failedMemberLabel,
            reason: feedbackReason,
          },
        )
      : feedback.memberLabel
        ? intl.formatMessage(
            { id: "settings.lsp.sidebarWriteFailedMember" },
            { member: feedback.memberLabel, reason: feedbackReason },
          )
        : intl.formatMessage({ id: "settings.lsp.sidebarWriteFailed" }, { reason: feedbackReason })
    : null;
  return (
    <TooltipContent
      side="right"
      align="start"
      sideOffset={6}
      collisionPadding={8}
      className="max-h-[var(--radix-tooltip-content-available-height)] max-w-[min(23rem,var(--radix-tooltip-content-available-width))] flex-col items-start gap-2 overflow-y-auto p-2.5 text-left"
      // 根因：触发图标持有键盘焦点时，点击浮层内开关的 mousedown 会使触发器 blur，导致 Radix Tooltip 在 click 触发前关闭浮层。
      // 修复依据：在浮层容器阻止 mousedown 默认焦点转移并隔离冒泡，使键盘聚焦后点击浮层内开关与按钮仍可稳定生效。
      onMouseDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <CodeXml aria-hidden className="size-3.5 shrink-0 text-brand" />
          <span className="font-medium">{title}</span>
          {localCount > 1 ? (
            <span className="rounded-sm bg-tooltip-tag px-1.5 py-0.5 text-ui-xs tabular-nums text-tooltip-tag-foreground">
              {intl.formatMessage(
                { id: "settings.lsp.enabledCount" },
                { active: activeAuthorizedCount, total: localCount },
              )}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          {localCount > 1 && canToggle ? (
            <button
              type="button"
              data-testid="sidebar-lsp-toggle-all"
              disabled={toggling}
              className="inline-flex shrink-0 items-center rounded-md border border-border/80 bg-tooltip-tag px-2 py-0.5 text-ui-xs font-medium text-tooltip-foreground hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused disabled:opacity-50"
              onClick={(event) => {
                event.stopPropagation();
                onToggleAll();
              }}
            >
              {intl.formatMessage({
                id: currentlyAuthorized ? "settings.lsp.disableAll" : "settings.lsp.enableAll",
              })}
            </button>
          ) : null}
          {hasLocalMember ? (
            <button
              type="button"
              data-testid="sidebar-lsp-open-settings"
              aria-label={intl.formatMessage({ id: "settings.lsp.openSettingsAria" })}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border/80 bg-tooltip-tag px-2 py-0.5 text-ui-xs font-medium text-tooltip-foreground hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
              onClick={(event) => {
                event.stopPropagation();
                onOpenSettings();
              }}
            >
              <Settings2 aria-hidden className="size-3" />
              <span>{intl.formatMessage({ id: "settings.lsp.openSettings" })}</span>
            </button>
          ) : null}
        </div>
      </div>
      {rows.map((row) => {
        const { member, status } = row;
        const memberLabel = member.label || getPathLeaf(member.workspacePath);
        return (
          <div key={member.id} className="flex w-full min-w-0 items-center justify-between gap-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                <span className="font-medium">{memberLabel}</span>
                {member.remote ? (
                  <span className="text-ui-xs text-tooltip-tag-foreground">
                    {intl.formatMessage({ id: "settings.lsp.remoteMember" })}
                  </span>
                ) : (
                  <span className="text-ui-xs text-tooltip-tag-foreground">
                    {intl.formatMessage({
                      id:
                        status?.trusted === undefined
                          ? "settings.lsp.unknownTrust"
                          : status.trusted
                            ? "settings.lsp.authorized"
                            : "settings.lsp.untrusted",
                    })}
                    {" · "}
                    {intl.formatMessage({ id: runtimeLabel(status) })}
                    {status?.running && status.activeServers?.length ? (
                      <span className="font-mono">{` (${status.activeServers.join(", ")})`}</span>
                    ) : null}
                  </span>
                )}
              </div>
              <div className="font-mono text-ui-xs text-tooltip-tag-foreground">
                {status?.root ?? member.workspacePath}
              </div>
            </div>
            {canWriteSettings && isToggleableMemberRow(row) ? (
              <Switch
                size="sm"
                data-testid={`sidebar-lsp-member-switch-${member.id}`}
                aria-label={`${memberLabel} · ${title}`}
                checked={Boolean(row.status.enabled && row.status.trusted)}
                disabled={toggling}
                onCheckedChange={(value) =>
                  onToggleSingleMember(member.workspacePath, row.status, value, memberLabel)
                }
              />
            ) : null}
          </div>
        );
      })}
      {feedbackText ? (
        <div
          role="alert"
          data-testid="sidebar-lsp-feedback"
          className="w-full rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5 text-ui-xs text-destructive"
        >
          {feedbackText}
        </div>
      ) : null}
      {canToggle ? (
        <div className="w-full border-t border-border/60 pt-1.5 text-ui-xs text-tooltip-tag-foreground">
          {intl.formatMessage({
            id: currentlyAuthorized
              ? "settings.lsp.quickToggleDisableHint"
              : "settings.lsp.quickToggleEnableHint",
          })}
        </div>
      ) : null}
    </TooltipContent>
  );
}
