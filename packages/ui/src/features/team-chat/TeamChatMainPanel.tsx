import { useMemo } from "react";
import type { ParseQuickTeamProjectCandidate } from "@lcode/shared";
import { AutomationsMainBreadcrumbFrame } from "@/features/settings/automations/AutomationsMainBreadcrumbFrame.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { WorkspaceShellLayoutProps } from "@/features/app-shell/layout/types.js";
import { TeamChatWorkspace } from "./TeamChatWorkspace.js";

export function TeamChatMainPanel({
  isDesktop,
  workspaceTabs,
  openTeamRoomId,
  onActiveTeamRoomIdChange,
}: {
  isDesktop: boolean;
  workspaceTabs: WorkspaceShellLayoutProps["workspaceTabs"];
  openTeamRoomId: string | null;
  onActiveTeamRoomIdChange: (roomId: string | null) => void;
}) {
  const { intl } = useLCodeIntl();
  const projects = useMemo<ParseQuickTeamProjectCandidate[]>(() => {
    const seen = new Set<string>();
    const list: ParseQuickTeamProjectCandidate[] = [];
    for (const tab of workspaceTabs) {
      if (tab.workspacePurpose === "conversation") continue;
      const workspaceKey = tab.workspaceIdentity?.trim() || tab.workspacePath;
      if (!workspaceKey || seen.has(workspaceKey)) continue;
      seen.add(workspaceKey);
      list.push({
        workspaceKey,
        workspacePath: tab.workspacePath,
        ...(tab.workspaceIdentity ? { workspaceIdentity: tab.workspaceIdentity } : {}),
        ...(tab.remoteSessionId ? { remoteSessionId: tab.remoteSessionId } : {}),
        label: tab.label,
        isRemote: Boolean(tab.remoteSessionId || tab.remoteTarget || tab.workspaceIdentity),
      });
    }
    return list;
  }, [workspaceTabs]);

  return (
    <main className="flex h-full min-h-0 flex-1 flex-col bg-background">
      <AutomationsMainBreadcrumbFrame
        isDesktop={isDesktop}
        sectionLabel={intl.formatMessage({ id: "teamChat.nav.title" })}
        ariaLabel={intl.formatMessage({ id: "teamChat.nav.title" })}
      >
        <div className="min-h-0 flex-1 overflow-hidden">
          <TeamChatWorkspace
            projects={projects}
            initialRoomId={openTeamRoomId}
            onActiveRoomIdChange={onActiveTeamRoomIdChange}
          />
        </div>
      </AutomationsMainBreadcrumbFrame>
    </main>
  );
}
