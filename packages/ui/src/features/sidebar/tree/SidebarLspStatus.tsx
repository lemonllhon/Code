import { createContext, useContext, useMemo, type ReactNode } from "react";
import { Wrench } from "lucide-react";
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

export function SidebarLspStatus({
  tab,
  project,
}: {
  tab: WorkspaceTabState;
  project?: ProjectDefinition;
}) {
  const context = useContext(SidebarLspContext);
  const openSettingsTab = useOptionalTabStore((state) => state.openSettingsTab);
  const { intl } = useLCodeIntl();
  const members = useMemo(() => lspProjectMembers(tab, project), [tab, project]);
  if (!context || !members.length) return null;
  const rows = members.map((member) => ({
    member,
    status: member.remote ? undefined : context.statuses.get(member.workspacePath),
  }));
  const running = rows.some(({ status }) => status?.running === true);
  const hasLocalMember = members.some((member) => !member.remote);
  const title = intl.formatMessage({ id: "settings.lsp.title" });
  const openLspSettings = () => {
    if (!hasLocalMember) return;
    setPendingSettingsSection("languageServers");
    openSettingsTab();
  };
  // 快速跨行时，上一行可滚动提示的指针过渡区不能拦住新一行的首次悬停。
  return (
    <TooltipProvider>
      <Tooltip
        onOpenChange={(open) => {
          if (open && members.some((member) => !member.remote)) context.refresh();
        }}
      >
        <TooltipTrigger asChild>
          <span
            role="img"
            tabIndex={0}
            aria-label={
              running ? `${title} · ${intl.formatMessage({ id: "settings.lsp.running" })}` : title
            }
            className={cn(
              "relative -mx-1 flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
              hasLocalMember ? "cursor-pointer" : "cursor-help",
              running ? "text-success" : "text-foreground-subtlest",
            )}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              if (event.detail === 1) openLspSettings();
            }}
            onDoubleClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.stopPropagation();
                event.preventDefault();
              }
            }}
          >
            <Wrench aria-hidden className="size-4">
              <path d="M9 9 5 5H4L2 2l3 1 1 2m8 10 1-1a2 2 0 0 1 3 0l3.5 3.5a2.8 2.8 0 0 1-4 4L14 18a2 2 0 0 1 0-3Z" />
            </Wrench>
            {running ? (
              <span className="absolute right-0 bottom-0 size-1.5 rounded-full bg-success" />
            ) : null}
          </span>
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
          <span className="font-medium">{title}</span>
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
              <div className="font-mono">{member.workspacePath}</div>
            </div>
          ))}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
