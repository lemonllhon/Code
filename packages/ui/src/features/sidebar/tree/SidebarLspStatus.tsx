import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { CodeXml } from "lucide-react";
import {
  findProjectDefinition,
  type LspSettingsFailure,
  type LspWorkspaceStatus,
  type ProjectDefinition,
} from "@lcode/shared";
import { Tooltip, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip.js";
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
import {
  isToggleableMemberRow,
  SidebarLspHoverCard,
  type SidebarLspWriteFeedback,
} from "./SidebarLspHoverCard.js";

const SidebarLspContext = createContext<ReturnType<typeof useLspWorkspaceStatuses> | null>(null);

export type SidebarLspVisualState = "running" | "authorized" | "partial" | "inactive";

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
  const { statuses, livePhase, refresh } = useLspWorkspaceStatuses(paths);
  const value = useMemo(() => ({ statuses, livePhase, refresh }), [statuses, livePhase, refresh]);
  return <SidebarLspContext.Provider value={value}>{children}</SidebarLspContext.Provider>;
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
  const [feedback, setFeedback] = useState<SidebarLspWriteFeedback | null>(null);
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
  const canWriteSettings = Boolean(settingService.updateLspSettings);
  const canToggle = Boolean(hasLocalMember && canWriteSettings && toggleableRows.length > 0);
  const currentlyAuthorized =
    toggleableRows.length > 0 &&
    toggleableRows.every(({ status }) => status.enabled === true && status.trusted === true);

  const visualState: SidebarLspVisualState = running
    ? "running"
    : allActiveAuthorized
      ? "authorized"
      : anyActiveAuthorized
        ? "partial"
        : "inactive";

  const title = intl.formatMessage({ id: "settings.lsp.title" });
  const ariaLabel = running
    ? `${title} · ${intl.formatMessage({ id: "settings.lsp.running" })}`
    : visualState === "partial"
      ? `${title} · ${intl.formatMessage(
          { id: "settings.lsp.partialAuthorized" },
          { active: activeAuthorizedCount, total: localRows.length },
        )}`
      : visualState === "authorized"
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
    const nextTrusted = !currentlyAuthorized;
    const targets = toggleableRows.filter(({ status }) => status.trusted !== nextTrusted);
    let succeeded = 0;
    let currentMemberLabel: string | undefined;
    setToggling(true);
    setFeedback(null);
    // 根因：此前逐项提交 updateLspSettings 时丢弃了业务失败返回值且未捕获异常，部分成功或失败时用户无任何反馈。
    // 修复依据：逐项检查失败返回值与异常，遇错即停并区分整体失败与部分成功提示，同时展开浮层确保用户可见。
    const reportFailure = (reason?: LspSettingsFailure) => {
      if (succeeded > 0 && currentMemberLabel) {
        setFeedback({
          kind: "partial",
          reason,
          succeeded,
          total: targets.length,
          failedMemberLabel: currentMemberLabel,
        });
      } else {
        setFeedback({
          kind: "failed",
          reason,
          memberLabel: targets.length > 1 ? currentMemberLabel : undefined,
        });
      }
      setOpen(true);
    };
    try {
      if (nextTrusted) {
        const primary = toggleableRows[0]!;
        if (toggleableRows.some(({ status }) => status.enabled === false)) {
          const failure = await updateLspSettings({
            workspacePath: primary.member.workspacePath,
            root: primary.status.root,
            kind: "enabled",
            value: true,
          });
          if (failure) {
            reportFailure(failure);
            return;
          }
        }
      }
      for (const { member, status } of targets) {
        currentMemberLabel = member.label || getPathLeaf(member.workspacePath);
        const failure = await updateLspSettings({
          workspacePath: member.workspacePath,
          root: status.root,
          kind: "trusted",
          value: nextTrusted,
        });
        if (failure) {
          reportFailure(failure);
          return;
        }
        succeeded++;
      }
    } catch {
      reportFailure(undefined);
    } finally {
      setToggling(false);
      context.refresh();
    }
  };

  const toggleSingleMember = async (
    workspacePath: string,
    status: LspWorkspaceStatus & { root: string; trusted: boolean },
    nextEnabled: boolean,
    memberLabel: string,
  ) => {
    const updateLspSettings = settingService.updateLspSettings;
    if (!updateLspSettings || toggling) return;
    setToggling(true);
    setFeedback(null);
    try {
      if (nextEnabled) {
        if (status.enabled === false) {
          const failure = await updateLspSettings({
            workspacePath,
            root: status.root,
            kind: "enabled",
            value: true,
          });
          if (failure) {
            setFeedback({ kind: "failed", reason: failure, memberLabel });
            setOpen(true);
            return;
          }
        }
        if (!status.trusted) {
          const failure = await updateLspSettings({
            workspacePath,
            root: status.root,
            kind: "trusted",
            value: true,
          });
          if (failure) {
            setFeedback({ kind: "failed", reason: failure, memberLabel });
            setOpen(true);
            return;
          }
        }
      } else if (status.trusted) {
        const failure = await updateLspSettings({
          workspacePath,
          root: status.root,
          kind: "trusted",
          value: false,
        });
        if (failure) {
          setFeedback({ kind: "failed", reason: failure, memberLabel });
          setOpen(true);
          return;
        }
      }
    } catch {
      setFeedback({ kind: "failed", memberLabel });
      setOpen(true);
    } finally {
      setToggling(false);
      context.refresh();
    }
  };

  const iconGraphic = (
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

  // 原因：固定 --color-icon-blue 亮蓝在素笺褐/落晖黄等暖色主题中严重违和，且两态着色无法体现多目录项目仅部分开启；
  // 修复依据：全部采用随 8 套主题联动变化的语义色 token（running=success，authorized=brand+selected，partial=warning 虚线框，inactive=弱化前景色）。
  const triggerClassName = cn(
    "relative -mx-0.5 flex size-6 shrink-0 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
    !hasLocalMember && "cursor-help",
    toggling && "cursor-wait opacity-70",
    visualState === "running"
      ? "bg-selected text-success ring-1 ring-inset ring-success/40 hover:bg-hover"
      : visualState === "authorized"
        ? "bg-selected text-brand ring-1 ring-inset ring-border hover:bg-hover"
        : visualState === "partial"
          ? "border border-dashed border-warning/70 bg-surface/65 text-warning hover:bg-hover"
          : "text-foreground-subtlest opacity-80 hover:bg-hover hover:text-foreground-subtle hover:opacity-100",
  );

  const markTriggerInteraction = () => {
    suppressTriggerCloseRef.current = true;
    setTimeout(() => {
      suppressTriggerCloseRef.current = false;
    }, 0);
  };

  return (
    <TooltipProvider>
      <Tooltip
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && suppressTriggerCloseRef.current) return;
          setOpen(nextOpen);
          if (!nextOpen) setFeedback(null);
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
                  // 已阻止键盘合成点击；继续抑制关闭会吞掉紧随其后的 Escape。
                  event.preventDefault();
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
        <SidebarLspHoverCard
          title={title}
          rows={rows}
          localCount={localRows.length}
          activeAuthorizedCount={activeAuthorizedCount}
          hasLocalMember={hasLocalMember}
          canToggle={canToggle}
          canWriteSettings={canWriteSettings}
          currentlyAuthorized={currentlyAuthorized}
          toggling={toggling}
          feedback={feedback}
          onToggleAll={() => void toggleProjectAuthorization()}
          onToggleSingleMember={(workspacePath, status, nextEnabled, memberLabel) =>
            void toggleSingleMember(workspacePath, status, nextEnabled, memberLabel)
          }
          onOpenSettings={openLspSettings}
        />
      </Tooltip>
    </TooltipProvider>
  );
}
