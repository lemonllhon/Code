import { useState } from "react";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import {
  useSessionConfigurationProjects,
  sessionConfigurationProjectKey as projectKey,
  type SessionConfigurationProject as Project,
} from "@/features/settings/prompts-memory/hooks/useSessionConfigurationProjects.js";
import { useWorkspaceServicesResolution } from "@/shared/hooks/useWorkspaceServices.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { formatRemoteWorkspaceTargetSubtitle } from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
import { SessionConfigurationForm } from "./SessionConfigurationForm.js";
import { VoiceInputSettingsCard } from "@/features/voice-input/settings/VoiceInputSettingsCard.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";

const DEFAULT_SCOPE = "default";
function ProjectConfiguration({ project }: { project: Project }) {
  const { intl } = useLCodeIntl();
  const target = useWorkspaceServicesResolution(
    project.workspacePath,
    project.remoteSessionId,
    project.workspaceIdentity,
    project.remoteTarget,
  );
  const [owner, setOwner] = useState({ services: target.services, revision: 0 });
  // 原因：同 identity/sessionId 的 accessor 换代后旧保存仍在 pending，曾锁住新连接表单。
  // 表单状态属于当前服务实例；同步换 key，迟到完成/错误留在已卸载的旧实例。
  if (owner.services !== target.services)
    setOwner({ services: target.services, revision: owner.revision + 1 });
  if (!target.rpcReady)
    return (
      <SettingsNotice tone="warning" role="status">
        {intl.formatMessage({ id: "settings.configuration.remoteDisconnected" })}
      </SettingsNotice>
    );
  return (
    <ServiceProvider services={target.services}>
      <SessionConfigurationForm key={owner.revision} project={project} />
    </ServiceProvider>
  );
}

export function SessionConfigurationSection({
  workspaceTabs,
  activeWorkspacePath,
  activeWorkspaceIdentity,
  isDesktop = true,
  focusVoiceInputCard = false,
  onVoiceInputFocusHandled,
  onReturnToComposer,
}: {
  workspaceTabs: WorkspaceTabState[];
  activeWorkspacePath?: string | null;
  activeWorkspaceIdentity?: string;
  isDesktop?: boolean;
  focusVoiceInputCard?: boolean;
  onVoiceInputFocusHandled?: () => void;
  onReturnToComposer?: () => void;
}) {
  const { intl } = useLCodeIntl();
  const projects = useSessionConfigurationProjects(workspaceTabs);
  const [selection, setSelection] = useState<{ key: string; project?: Project }>(() => ({
    key: activeWorkspacePath
      ? projectKey({
          workspacePath: activeWorkspacePath,
          workspaceIdentity: activeWorkspaceIdentity,
          label: "",
        })
      : DEFAULT_SCOPE,
  }));
  const fromSources = projects.find((project) => projectKey(project) === selection.key);
  // 原因：仅在 live 注册表中的项目断线后会消失，旧逻辑悄悄切到全局配置，易误改默认值。
  // 只保留当前选择的元数据；在线状态和 accessor 仍完全由注册表解析。
  const remembered = selection.project;
  const selected =
    fromSources ??
    (remembered?.workspaceIdentity || remembered?.remoteTarget || remembered?.remoteSessionId
      ? remembered
      : undefined);
  if (fromSources && fromSources !== remembered)
    setSelection({ key: selection.key, project: fromSources });
  const options = selected && !fromSources ? [...projects, selected] : projects;
  const value = selected ? selection.key : DEFAULT_SCOPE;
  return (
    <div className="min-w-0 space-y-5" data-testid="settings-configuration-section">
      <div className="flex min-w-0 flex-wrap items-center gap-2.5 rounded-xl border border-card-border bg-card px-4 py-3">
        <span className="text-ui-sm font-medium text-foreground-subtle">
          {intl.formatMessage({ id: "settings.worktrees.project" })}
        </span>
        <Select
          value={value}
          onValueChange={(key) =>
            setSelection({ key, project: projects.find((project) => projectKey(project) === key) })
          }
        >
          <SelectTrigger
            size="lg"
            className="w-full sm:w-auto sm:min-w-56 sm:max-w-80"
            aria-label={intl.formatMessage({ id: "settings.worktrees.project" })}
            data-testid="configuration-project"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={DEFAULT_SCOPE}>
              {intl.formatMessage({ id: "settings.configuration.default" })}
            </SelectItem>
            {options.map((project) => (
              <SelectItem key={projectKey(project)} value={projectKey(project)}>
                {project.label}
                {project.remoteTarget
                  ? ` · ${formatRemoteWorkspaceTargetSubtitle(project.remoteTarget)}`
                  : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {selected ? (
        <ProjectConfiguration key={selection.key} project={selected} />
      ) : (
        <SessionConfigurationForm key={DEFAULT_SCOPE} />
      )}
      <VoiceInputSettingsCard
        isDesktop={isDesktop}
        shouldFocusOnMount={focusVoiceInputCard}
        onFocusHandled={onVoiceInputFocusHandled}
        onReturnToComposer={onReturnToComposer}
      />
    </div>
  );
}
