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
} from "@/hooks/useSessionConfigurationProjects.js";
import {
  useBaseWorkspaceServices,
  useWorkspaceServicesResolution,
} from "@/hooks/useWorkspaceServices.js";
import { PROMPT_RULES_TARGET, usePromptSettingsTarget } from "@/hooks/useOpenPromptSettings.js";
import { usePromptLibrary } from "@/hooks/usePromptLibrary.js";
import { useOptionalTabStore } from "@/store/TabStoreProvider.js";
import { useLCodeSessionStore } from "@/store/lcodeSessionStore.js";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { formatRemoteWorkspaceTargetSubtitle } from "@/lib/remoteWorkspaceHistory.js";
import { PromptRuleEditor } from "./PromptRuleEditor.js";
import { PromptSelect } from "./PromptSelect.js";
import { PromptLibraryManager } from "./PromptLibraryManager.js";
import { PromptProjectSettings } from "./PromptProjectSettings.js";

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
  const sharedRules =
    project &&
    allProjects.some(
      (item) => projectKey(item) !== selectedKey && workspaceKey(item) === workspaceKey(project),
    );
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
  const projectResolution = useWorkspaceServicesResolution(
    project?.workspacePath,
    project?.remoteSessionId,
    project?.workspaceIdentity,
    project?.remoteTarget,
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
    <p role="status" className="text-ui-sm">
      {t("offline")}
    </p>
  ) : error ? (
    <div className="space-y-2">
      <p role="alert" className="break-words text-ui-sm text-destructive">
        {error}
      </p>
      <Button size="sm" variant="outline" onClick={refresh}>
        {t("reload")}
      </Button>
    </div>
  ) : (
    <p role="status" className="text-ui-sm">
      {t("loading")}
    </p>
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
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
          <TabsList aria-label={t("title")} className="max-w-full flex-wrap justify-start gap-1">
            <TabsTrigger value={MODEL_PROMPTS} className="flex-none px-3 py-1.5">
              <Library aria-hidden />
              {t("modelPrompts")}
            </TabsTrigger>
            <TabsTrigger value={PROMPT_RULES_TARGET} className="flex-none px-3 py-1.5">
              <FileText aria-hidden />
              {t("projectSettings")}
            </TabsTrigger>
            <TabsTrigger value={HOST_RULES} className="flex-none px-3 py-1.5">
              <ShieldCheck aria-hidden />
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
              {!remote || projectResolution.rpcReady ? (
                <PromptRuleEditor
                  key={JSON.stringify([selectedKey, directory])}
                  service={remote ? projectResolution.services.fileService : host.fileService}
                  directory={directory}
                  sharedRules={sharedRules}
                  openGenerator={directory === project.workspacePath ? openGenerator : undefined}
                />
              ) : (
                enabled && (
                  <p role="status" className="text-ui-sm">
                    {t("offline")}
                  </p>
                )
              )}
            </>
          ) : (
            <p role="status" className="text-ui-sm">
              {t("noProjects")}
            </p>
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
