import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { Settings2, Wrench } from "lucide-react";
import {
  findProjectDefinition,
  type LspWorkspaceStatus,
  type ProjectDefinition,
} from "@lcode/shared";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip.js";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import { useOptionalTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { setPendingSettingsSection } from "@/features/settings/shell/model/settingsNavigation.js";
import {
  lspProjectMembers,
  useLspWorkspaceStatuses,
} from "@/shared/hooks/useLspWorkspaceStatuses.js";
import { useBaseWorkspaceServices } from "@/shared/hooks/useWorkspaceServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getPathLeaf } from "@/shared/lib/path.js";
import { cn } from "@/shared/lib/utils.js";

const SidebarLspContext = createContext<ReturnType<typeof useLspWorkspaceStatuses> | null>(null);

export function SidebarLspProvider({
  projects,
  definitions,
  visible,
  isOpen,
  children,
}: {
  projects: readonly WorkspaceTabState[];
  definitions?: readonly ProjectDefinition[];
  visible: boolean;
  isOpen(tab: WorkspaceTabState): boolean;
  children: ReactNode;
}) {
  const localProjects = useMemo(() => {
    if (!visible || !definitions) return [];
    return projects.map((tab) => {
      const project = findProjectDefinition(
        definitions,
        tab.workspacePath,
        tab.workspaceIdentity,
        tab.localProjectId,
      );
      const paths = lspProjectMembers(tab, project)
        .filter((member) => !member.remote)
        .map((member) => member.workspacePath);
      return { tab, paths };
    });
  }, [definitions, projects, visible]);
  const paths = localProjects.flatMap((entry) => (isOpen(entry.tab) ? entry.paths : []));
  const { statuses, refresh } = useLspWorkspaceStatuses(paths);
  const value = useMemo(() => ({ statuses, refresh }), [statuses, refresh]);
  return <SidebarLspContext.Provider value={value}>{children}</SidebarLspContext.Provider>;
}

function runtimeLabel(status?: LspWorkspaceStatus) {
  if (status?.running === true) return "settings.lsp.running";
  if (status?.running !== false) return "settings.lsp.unknown";
  if (status.enabled === false) return "settings.lsp.disabled";
  return status.enabled && status.trusted ? "settings.lsp.standby" : "settings.lsp.notRunning";
}

type ToggleableMemberRow = {
  member: ReturnType<typeof lspProjectMembers>[number];
  status: LspWorkspaceStatus & { root: string; trusted: boolean };
};

function isToggleableMemberRow(row: {
  member: ReturnType<typeof lspProjectMembers>[number];
  status: LspWorkspaceStatus | undefined;
}): row is ToggleableMemberRow {
  return Boolean(!row.member.remote && row.status?.root && row.status.trusted !== undefined);
}

export function SidebarLspStatus({
  tab,
  project,
}: {
  tab: WorkspaceTabState;
  project?: ProjectDefinition;
}) {
  const context = useContext(SidebarLspContext);
  const { settingService } = useBaseWorkspaceServices();
  const addTab = useOptionalTabStore((state) => state.addTab);
  const openSettingsTab = useOptionalTabStore((state) => state.openSettingsTab);
  const { intl } = useLCodeIntl();
  const [open, setOpen] = useState(false);
  const [toggling, setToggling] = useState(false);
  // 原因：Radix Tooltip 默认在点击 Trigger 时立即收起浮层；
  // 修复依据：单击侧栏语言服务器图标用于原地切换授权，抑制点击触发的瞬时收起以便用户实时看到状态翻转。
  const suppressTriggerCloseRef = useRef(false);
  const members = useMemo(() => lspProjectMembers(tab, project), [tab, project]);
  if (!context || !members.length) return null;

  const rows = members.map((member) => ({
    member,
    status: member.remote ? undefined : context.statuses.get(member.workspacePath),
  }));
  const localRows = rows.filter(({ member }) => !member.remote);
  const hasLocalMember = localRows.length > 0;
  const running = localRows.some(({ status }) => status?.running === true);
  const activeAuthorizedCount = localRows.filter(
    ({ status }) => status?.enabled === true && status.trusted === true,
  ).length;
  const anyActiveAuthorized = activeAuthorizedCount > 0;
  const allActiveAuthorized = hasLocalMember && activeAuthorizedCount === localRows.length;
  const toggleableRows = localRows.filter(isToggleableMemberRow);
  const canToggle = Boolean(
    hasLocalMember && settingService.updateLspSettings && toggleableRows.length > 0,
  );
  const currentlyAuthorized =
    toggleableRows.length > 0 &&
    toggleableRows.every(({ status }) => status.enabled === true && status.trusted === true);

  const visualState: "running" | "authorized" | "inactive" = running
    ? "running"
    : anyActiveAuthorized
      ? "authorized"
      : "inactive";

  const title = intl.formatMessage({ id: "settings.lsp.title" });
  const ariaLabel = running
    ? `${title} · ${intl.formatMessage({ id: "settings.lsp.running" })}`
    : anyActiveAuthorized
      ? `${title} · ${intl.formatMessage({ id: "settings.lsp.authorized" })}`
      : title;

  const openLspSettings = () => {
    if (!hasLocalMember) return;
    setOpen(false);
    addTab?.(tab.workspacePath, tab);
    setPendingSettingsSection("languageServers");
    openSettingsTab?.();
  };

  const toggleProjectAuthorization = async () => {
    if (!hasLocalMember || toggling) return;
    const updateLspSettings = settingService.updateLspSettings;
    if (!updateLspSettings) return;
    if (!toggleableRows.length) {
      context.refresh();
      return;
    }
    setToggling(true);
    try {
      if (!currentlyAuthorized) {
        const primary = toggleableRows[0]!;
        if (toggleableRows.some(({ status }) => status.enabled === false)) {
          await updateLspSettings({
            workspacePath: primary.member.workspacePath,
            root: primary.status.root,
            kind: "enabled",
            value: true,
          });
        }
        for (const { member, status } of toggleableRows) {
          if (!status.trusted) {
            await updateLspSettings({
              workspacePath: member.workspacePath,
              root: status.root,
              kind: "trusted",
              value: true,
            });
          }
        }
      } else {
        for (const { member, status } of toggleableRows) {
          if (status.trusted) {
            await updateLspSettings({
              workspacePath: member.workspacePath,
              root: status.root,
              kind: "trusted",
              value: false,
            });
          }
        }
      }
    } finally {
      setToggling(false);
      context.refresh();
    }
  };

  const iconGraphic = (
    <>
      <Wrench aria-hidden className="size-4">
        <path d="M9 9 5 5H4L2 2l3 1 1 2m8 10 1-1a2 2 0 0 1 3 0l3.5 3.5a2.8 2.8 0 0 1-4 4L14 18a2 2 0 0 1 0-3Z" />
      </Wrench>
      {running ? (
        <span
          aria-hidden
          className="absolute right-0.5 bottom-0.5 size-1.5 rounded-full bg-success"
        />
      ) : anyActiveAuthorized ? (
        <span
          aria-hidden
          className={cn(
            "absolute right-0.5 bottom-0.5 size-1.5 rounded-full",
            allActiveAuthorized ? "bg-icon-blue" : "border border-icon-blue bg-sidebar",
          )}
        />
      ) : null}
    </>
  );

  const triggerClassName = cn(
    "relative -mx-1 flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
    !hasLocalMember && "cursor-help",
    toggling && "cursor-wait opacity-70",
    visualState === "running"
      ? "bg-selected/70 text-success"
      : visualState === "authorized"
        ? "bg-selected/60 text-icon-blue"
        : "text-foreground-subtlest",
  );

  const markTriggerInteraction = () => {
    suppressTriggerCloseRef.current = true;
    setTimeout(() => {
      suppressTriggerCloseRef.current = false;
    }, 0);
  };

  // 快速跨行时，上一行可滚动提示的指针过渡区不能拦住新一行的首次悬停。
  return (
    <TooltipProvider>
      <Tooltip
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && suppressTriggerCloseRef.current) return;
          setOpen(nextOpen);
          if (nextOpen && hasLocalMember) context.refresh();
        }}
      >
        <TooltipTrigger asChild>
          {hasLocalMember ? (
            <button
              type="button"
              data-lsp-visual-state={visualState}
              aria-label={ariaLabel}
              aria-pressed={currentlyAuthorized}
              aria-busy={toggling || undefined}
              className={triggerClassName}
              onMouseDown={(event) => {
                // 鼠标点击侧栏状态图标不应夺走聊天输入框焦点；键盘 Tab 仍正常聚焦。
                event.preventDefault();
                event.stopPropagation();
              }}
              onPointerDown={(event) => {
                event.stopPropagation();
                markTriggerInteraction();
              }}
              onClick={(event) => {
                event.stopPropagation();
                void toggleProjectAuthorization();
              }}
              onDoubleClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.stopPropagation();
                  event.preventDefault();
                  markTriggerInteraction();
                  void toggleProjectAuthorization();
                }
              }}
            >
              {iconGraphic}
            </button>
          ) : (
            <span
              role="img"
              tabIndex={0}
              data-lsp-visual-state={visualState}
              aria-label={ariaLabel}
              className={triggerClassName}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
            >
              {iconGraphic}
            </span>
          )}
        </TooltipTrigger>
        <TooltipContent
          side="right"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className="max-h-[var(--radix-tooltip-content-available-height)] flex-col items-start gap-2 overflow-y-auto p-2.5 text-left"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <div className="flex w-full items-center justify-between gap-3">
            <span className="font-medium">{title}</span>
            {hasLocalMember ? (
              <button
                type="button"
                data-testid="sidebar-lsp-open-settings"
                aria-label={intl.formatMessage({ id: "settings.lsp.openSettingsAria" })}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border/80 bg-tooltip-tag px-2 py-0.5 text-ui-xs font-medium text-tooltip-foreground transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
                onClick={(event) => {
                  event.stopPropagation();
                  openLspSettings();
                }}
              >
                <Settings2 aria-hidden className="size-3" />
                <span>{intl.formatMessage({ id: "settings.lsp.openSettings" })}</span>
              </button>
            ) : null}
          </div>
          {rows.map(({ member, status }) => (
            <div key={member.id} className="w-full min-w-0">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="font-medium">
                  {member.label || getPathLeaf(member.workspacePath)}
                </span>
                {member.remote ? (
                  intl.formatMessage({ id: "settings.lsp.remoteMember" })
                ) : (
                  <span>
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
                      <span className="font-mono text-foreground-subtlest">
                        {` (${status.activeServers.join(", ")})`}
                      </span>
                    ) : null}
                  </span>
                )}
              </div>
              <div className="font-mono">{status?.root ?? member.workspacePath}</div>
            </div>
          ))}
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
      </Tooltip>
    </TooltipProvider>
  );
}
