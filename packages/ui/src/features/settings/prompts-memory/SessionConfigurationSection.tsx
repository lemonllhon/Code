import { useEffect, useState } from "react";
import { MicIcon, ShieldCheck, SlidersHorizontal } from "lucide-react";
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
import { useVoiceInputSupported } from "@/features/voice-input/model/VoiceInputAdapterContext.js";
import {
  addSettingsCardTargetListener,
  consumePendingSettingsCardTarget,
} from "@/features/settings/shell/model/settingsCardIntent.js";
import { SettingsNotice } from "@/features/settings/shell/SettingsPrimitives.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";

const DEFAULT_SCOPE = "default";
type ConfigurationTab = "defaults" | "execution" | "voice";

// 与自动备份设置页共用一致的分段标签视觉语言，适配 8 套静态主题与窄屏折行。
const CONFIG_TAB_TRIGGER_CLASS =
  "min-h-7 flex-none rounded-lg border border-transparent bg-transparent px-3 py-1 text-ui-sm font-medium text-foreground-subtle data-active:border-border/70 data-active:bg-selected data-active:text-foreground data-active:shadow-none";

function ProjectConfiguration({
  project,
  section,
}: {
  project: Project;
  section: "defaults" | "execution";
}) {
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
      <SessionConfigurationForm key={owner.revision} project={project} section={section} />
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
  const voiceSupported = useVoiceInputSupported();
  const projects = useSessionConfigurationProjects(workspaceTabs);
  const [pendingVoiceFocus, setPendingVoiceFocus] = useState(
    () => focusVoiceInputCard || consumePendingSettingsCardTarget() === "voiceInput",
  );
  const [activeTab, setActiveTab] = useState<ConfigurationTab>(() =>
    voiceSupported && pendingVoiceFocus ? "voice" : "defaults",
  );
  const [selection, setSelection] = useState<{ key: string; project?: Project }>(() => ({
    key: activeWorkspacePath
      ? projectKey({
          workspacePath: activeWorkspacePath,
          workspaceIdentity: activeWorkspaceIdentity,
          label: "",
        })
      : DEFAULT_SCOPE,
  }));

  useEffect(() => {
    if (focusVoiceInputCard && voiceSupported) {
      setPendingVoiceFocus(true);
      setActiveTab("voice");
    }
  }, [focusVoiceInputCard, voiceSupported]);

  useEffect(() => {
    return addSettingsCardTargetListener(() => {
      consumePendingSettingsCardTarget();
      if (!voiceSupported) return;
      setPendingVoiceFocus(true);
      setActiveTab("voice");
    });
  }, [voiceSupported]);

  const effectiveTab: ConfigurationTab =
    activeTab === "voice" && !voiceSupported ? "defaults" : activeTab;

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

  const projectSelector = (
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
  );

  return (
    <Tabs
      value={effectiveTab}
      onValueChange={(next) => setActiveTab(next as ConfigurationTab)}
      className="min-w-0 gap-4"
      data-testid="settings-configuration-section"
    >
      <TabsList
        aria-label={intl.formatMessage({ id: "settings.configuration.title" })}
        data-testid="configuration-tabs"
        className="inline-flex h-auto min-h-8 w-fit max-w-full flex-wrap items-center justify-start gap-0.5 rounded-xl border border-border bg-surface p-0.5"
      >
        <TabsTrigger
          value="defaults"
          data-testid="configuration-tab-defaults"
          className={CONFIG_TAB_TRIGGER_CLASS}
        >
          <SlidersHorizontal />
          <span>{intl.formatMessage({ id: "settings.configuration.group.defaults" })}</span>
        </TabsTrigger>
        <TabsTrigger
          value="execution"
          data-testid="configuration-tab-execution"
          className={CONFIG_TAB_TRIGGER_CLASS}
        >
          <ShieldCheck />
          <span>
            {intl.formatMessage({ id: "settings.configuration.group.executionAndReview" })}
          </span>
        </TabsTrigger>
        {voiceSupported ? (
          <TabsTrigger
            value="voice"
            data-testid="configuration-tab-voice"
            className={CONFIG_TAB_TRIGGER_CLASS}
          >
            <MicIcon />
            <span>{intl.formatMessage({ id: "voiceInput.card.title" })}</span>
          </TabsTrigger>
        ) : null}
      </TabsList>

      <TabsContent value="defaults" className="min-w-0 space-y-4">
        {projectSelector}
        {selected ? (
          <ProjectConfiguration key={selection.key} project={selected} section="defaults" />
        ) : (
          <SessionConfigurationForm key={DEFAULT_SCOPE} section="defaults" />
        )}
      </TabsContent>

      <TabsContent value="execution" className="min-w-0 space-y-4">
        {projectSelector}
        {selected ? (
          <ProjectConfiguration key={selection.key} project={selected} section="execution" />
        ) : (
          <SessionConfigurationForm key={DEFAULT_SCOPE} section="execution" />
        )}
      </TabsContent>

      {voiceSupported ? (
        <TabsContent value="voice" className="min-w-0">
          <VoiceInputSettingsCard
            isDesktop={isDesktop}
            shouldFocusOnMount={pendingVoiceFocus}
            onFocusHandled={() => {
              setPendingVoiceFocus(false);
              onVoiceInputFocusHandled?.();
            }}
            onReturnToComposer={onReturnToComposer}
          />
        </TabsContent>
      ) : null}
    </Tabs>
  );
}
