import { FileText, Library, ShieldCheck } from "lucide-react";
import {
  buildRemoteEnvironmentKey,
  isRemoteWorkspaceIdentity,
  resolveProjectPromptKey,
  type PromptLibraryChange,
} from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import {
  useSessionConfigurationProjects,
  type SessionConfigurationProject,
} from "@/features/settings/prompts-memory/hooks/useSessionConfigurationProjects.js";
import {
  useBaseWorkspaceServices,
  useWorkspaceServicesResolution,
} from "@/shared/hooks/useWorkspaceServices.js";
import {
  PROMPT_RULES_TARGET,
  usePromptSettingsTarget,
} from "@/features/settings/prompts-memory/hooks/useOpenPromptSettings.js";
import { usePromptLibrary } from "@/features/settings/prompts-memory/hooks/usePromptLibrary.js";
import { useOptionalTabStore } from "@/features/app-shell/store/TabStoreProvider.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { formatRemoteWorkspaceTargetSubtitle } from "@/features/remote-connection/model/remoteWorkspaceHistory.js";
import { PromptRuleEditor } from "./PromptRuleEditor.js";
import { ProjectInstructionSources } from "./ProjectInstructionSources.js";
import { PromptSelect } from "./PromptSelect.js";
import { PromptLibraryManager } from "./PromptLibraryManager.js";
import { PromptProjectSettings } from "./PromptProjectSettings.js";
import {
  SettingsEmptyState,
  SettingsNotice,
} from "@/features/settings/shell/SettingsPrimitives.js";

const HOST_RULES = "host-rules";
const MODEL_PROMPTS = "model-prompts";
const LOCAL_ENVIRONMENT = "local";
const workspaceKey = (project: SessionConfigurationProject) =>
  project.workspaceIdentity?.trim() || project.workspacePath;
const projectKey = (project: SessionConfigurationProject) =>
  resolveProjectPromptKey(workspaceKey(project), project.localProjectId);

function environmentKey(project: SessionConfigurationProject) {
  if (project.remoteTarget) return buildRemoteEnvironmentKey(project.remoteTarget);
  if (project.workspaceIdentity && isRemoteWorkspaceIdentity(project.workspaceIdentity)) {
    return project.workspaceIdentity;
  }
  return project.remoteSessionId || LOCAL_ENVIRONMENT;
}

export function PromptManagementSection({ workspaceTabs }: { workspaceTabs: WorkspaceTabState[] }) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const host = useBaseWorkspaceServices();
  const activate = useOptionalTabStore((state) => state.activateTabByPath);
  const addTab = useOptionalTabStore((state) => state.addTab);
  const allProjects = useSessionConfigurationProjects(workspaceTabs);
  const projects = new Map(allProjects.map((item) => [projectKey(item), item]));
  const target = usePromptSettingsTarget((state) => state.target);
  const selected = projects.get(target?.project ?? "");
  const environment = selected ? environmentKey(selected) : LOCAL_ENVIRONMENT;
  const environmentProjects = [...projects.values()].filter(
    (item) => environmentKey(item) === environment,
  );
  const project = selected ?? environmentProjects[0];
  const selectedKey = project ? projectKey(project) : "";
  const directory = (selected && target?.workingDirectory) || project?.workspacePath;
  const current = target?.promptId;
  const activeTab =
    current === PROMPT_RULES_TARGET || current === HOST_RULES ? current : MODEL_PROMPTS;
  const remote = environment !== LOCAL_ENVIRONMENT;
  const libraryHost = remote
    ? (environmentProjects.find((item) => item.remoteSessionId) ?? project)
    : undefined;
  const libraryResolution = useWorkspaceServicesResolution(
    libraryHost?.workspacePath,
    libraryHost?.remoteSessionId,
    libraryHost?.workspaceIdentity,
    libraryHost?.remoteTarget,
  );
  const services = remote ? libraryResolution.services : host;
  const enabled = !remote || libraryResolution.rpcReady;
  const { library, change, error, refresh } = usePromptLibrary(services.fileService, enabled);
  const options = environmentProjects.map((item) => ({
    value: projectKey(item),
    label: item.label,
    path: item.workspacePath,
  }));
  const environments = new Map([
    [LOCAL_ENVIRONMENT, { label: t("localEnvironment"), project: "" }],
  ]);
  for (const [key, item] of projects) {
    const owner = environmentKey(item);
    if (!environments.has(owner)) {
      environments.set(owner, {
        label: item.remoteTarget
          ? formatRemoteWorkspaceTargetSubtitle(item.remoteTarget)
          : item.label,
        project: key,
      });
    }
  }
  const select = (project: string, promptId?: string, workingDirectory?: string) =>
    usePromptSettingsTarget.setState({ target: { project, promptId, workingDirectory } });
  const save = (update: PromptLibraryChange) => change(library!.revision, update);
  const libraryStatus = !enabled ? (
    <SettingsNotice tone="warning" role="status">
      {t("offline")}
    </SettingsNotice>
  ) : error ? (
    <SettingsNotice
      tone="destructive"
      role="alert"
      action={
        <Button size="sm" variant="outline" onClick={refresh}>
          {t("reload")}
        </Button>
      }
    >
      {error}
    </SettingsNotice>
  ) : (
    <SettingsEmptyState role="status" description={t("loading")} />
  );

  function openGenerator() {
    if (!project || directory !== project.workspacePath) return false;
    if (
      !activate(project.workspacePath, {
        workspaceIdentity: project.workspaceIdentity,
        localProjectId: project.localProjectId,
      })
    ) {
      addTab(project.workspacePath, {
        workspaceIdentity: project.workspaceIdentity,
        remoteSessionId: project.remoteSessionId,
        remoteTarget: project.remoteTarget,
        localProjectId: project.localProjectId,
        workspacePurpose: "project",
      });
    }
    const drafts = useLCodeSessionStore.getState();
    drafts.startDraft(project.workspacePath, undefined, project.workspaceIdentity, {
      createSource: "project",
    });
    drafts.requestComposerTextInsert(project.workspacePath, "/init", project.workspaceIdentity);
    return true;
  }

  return (
    <div className="min-w-0 space-y-4" data-testid="settings-prompts">
      <Tabs
        value={activeTab}
        onValueChange={(value) =>
          select(
            target?.project ?? "",
            value === MODEL_PROMPTS ? undefined : value,
            target?.workingDirectory,
          )
        }
        className="min-w-0 gap-4"
      >
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <TabsList
            aria-label={t("title")}
            className="inline-flex h-auto min-h-8 w-fit max-w-full flex-wrap items-center justify-start gap-0.5 rounded-xl border border-border bg-surface p-0.5"
          >
            <TabsTrigger
              value={MODEL_PROMPTS}
              className="min-h-7 flex-none gap-1.5 rounded-lg border border-transparent bg-transparent px-3 py-1 text-ui-sm font-medium text-foreground-subtle data-active:border-border/70 data-active:bg-selected data-active:text-foreground data-active:shadow-none"
            >
              <Library className="size-3.5" aria-hidden />
              {t("modelPrompts")}
            </TabsTrigger>
            <TabsTrigger
              value={PROMPT_RULES_TARGET}
              className="min-h-7 flex-none gap-1.5 rounded-lg border border-transparent bg-transparent px-3 py-1 text-ui-sm font-medium text-foreground-subtle data-active:border-border/70 data-active:bg-selected data-active:text-foreground data-active:shadow-none"
            >
              <FileText className="size-3.5" aria-hidden />
              {t("projectSettings")}
            </TabsTrigger>
            <TabsTrigger
              value={HOST_RULES}
              className="min-h-7 flex-none gap-1.5 rounded-lg border border-transparent bg-transparent px-3 py-1 text-ui-sm font-medium text-foreground-subtle data-active:border-border/70 data-active:bg-selected data-active:text-foreground data-active:shadow-none"
            >
              <ShieldCheck className="size-3.5" aria-hidden />
              {t("personalRules")}
            </TabsTrigger>
          </TabsList>
          {environments.size > 1 && (
            <div className="w-full min-w-0 sm:w-64">
              <PromptSelect
                compact
                label={t("executionEnvironment")}
                value={environment}
                options={[...environments].map(([value, { label }]) => ({ value, label }))}
                onChange={(value) => select(environments.get(value)?.project ?? "", current)}
              />
            </div>
          )}
        </div>
        <TabsContent value={MODEL_PROMPTS} className="min-w-0">
          {library ? (
            <PromptLibraryManager
              key={environment}
              library={library}
              projects={options}
              modelService={services.modelSelectionService}
              change={save}
            />
          ) : (
            libraryStatus
          )}
        </TabsContent>
        <TabsContent value={PROMPT_RULES_TARGET} className="min-w-0 space-y-4">
          {project ? (
            <>
              <div className="grid min-w-0 items-center gap-2 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] sm:gap-4">
                <PromptSelect
                  compact
                  label={t("projectLabel")}
                  value={selectedKey}
                  options={options}
                  onChange={(key) => select(key, PROMPT_RULES_TARGET)}
                />
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <code className="min-w-0 wrap-anywhere font-mono text-ui-sm text-foreground-subtle">
                    {directory}
                  </code>
                  {directory !== project.workspacePath && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => select(selectedKey, PROMPT_RULES_TARGET)}
                    >
                      {t("projectRoot")}
                    </Button>
                  )}
                </div>
              </div>
              {library ? (
                <PromptProjectSettings
                  key={selectedKey}
                  library={library}
                  project={selectedKey}
                  change={save}
                />
              ) : (
                libraryStatus
              )}
              <ProjectInstructionSources
                key={JSON.stringify([selectedKey, directory])}
                project={project}
                allProjects={allProjects}
                directory={directory}
                openGenerator={directory === project.workspacePath ? openGenerator : undefined}
              />
            </>
          ) : (
            <SettingsEmptyState icon={<FileText />} role="status" description={t("noProjects")} />
          )}
        </TabsContent>
        <TabsContent value={HOST_RULES} className="min-w-0">
          {enabled ? (
            <PromptRuleEditor key={environment} service={services.fileService} />
          ) : (
            libraryStatus
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
