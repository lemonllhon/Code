import { FileText, Library, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { useServices } from "@/hooks/useServices.js";
import {
  useSessionConfigurationProjects,
  type SessionConfigurationProject,
} from "@/hooks/useSessionConfigurationProjects.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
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

const HOST_RULES = "host-rules";
const MODEL_PROMPTS = "model-prompts";
const projectKey = (project: SessionConfigurationProject) =>
  project.workspaceIdentity?.trim() || project.workspacePath;

export function PromptManagementSection({ workspaceTabs }: { workspaceTabs: WorkspaceTabState[] }) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const host = useServices();
  const activate = useOptionalTabStore((state) => state.activateTabByPath);
  const addTab = useOptionalTabStore((state) => state.addTab);
  const projects = useSessionConfigurationProjects(workspaceTabs);
  const target = usePromptSettingsTarget((state) => state.target);
  const selectedKey = target?.project ?? "";
  const project = projects.find((item) => projectKey(item) === selectedKey);
  const directory = target?.workingDirectory ?? project?.workspacePath;
  const resolved = useWorkspaceServicesResolution(
    project?.workspacePath,
    project?.remoteSessionId,
    project?.workspaceIdentity,
    project?.remoteTarget,
  );
  const enabled = !selectedKey || (Boolean(project) && resolved.rpcReady);
  const services = selectedKey ? resolved.services : host;
  const { library, change, error, refresh } = usePromptLibrary(services.fileService, enabled);
  const options = [
    { value: "", label: t("personal") },
    ...projects.map((item) => ({
      value: projectKey(item),
      label: item.remoteTarget
        ? `${item.label} · ${formatRemoteWorkspaceTargetSubtitle(item.remoteTarget)}`
        : item.label,
    })),
  ];
  const current = target?.promptId;
  const activeTab =
    current === PROMPT_RULES_TARGET || (current === HOST_RULES && resolved.isRemoteTarget)
      ? current
      : MODEL_PROMPTS;
  const select = (promptId?: string) =>
    usePromptSettingsTarget.setState({
      target: { project: selectedKey, promptId, workingDirectory: target?.workingDirectory },
    });

  function openGenerator() {
    if (!project || directory !== project.workspacePath) return false;
    if (!activate(project.workspacePath, { workspaceIdentity: project.workspaceIdentity })) {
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
    <div className="min-w-0 space-y-5" data-testid="settings-prompts">
      <div className="grid min-w-0 max-w-full items-center gap-2 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] sm:gap-4">
        <PromptSelect
          label={t("scope")}
          compact
          value={selectedKey}
          options={options}
          onChange={(key) =>
            usePromptSettingsTarget.setState({
              target: {
                project: key,
                promptId: current === PROMPT_RULES_TARGET ? current : undefined,
              },
            })
          }
        />
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <p className="min-w-0 wrap-anywhere text-ui-sm text-foreground-subtle">
            {project ? (
              <code className="font-mono">{directory ?? project.workspacePath}</code>
            ) : !selectedKey ? (
              t("personalHost")
            ) : null}
          </p>
          {project && directory !== project.workspacePath && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                usePromptSettingsTarget.setState({
                  target: { project: selectedKey, promptId: current },
                })
              }
            >
              {t("projectRoot")}
            </Button>
          )}
        </div>
      </div>
      {!enabled ? (
        <p role="status" className="text-ui-sm">
          {t("offline")}
        </p>
      ) : (
        <Tabs
          value={activeTab}
          onValueChange={(value) => select(value === MODEL_PROMPTS ? undefined : value)}
          className="min-w-0 gap-4"
        >
          <div className="border-b border-border pb-2">
            <TabsList aria-label={t("title")} className="max-w-full flex-wrap justify-start gap-1">
              <TabsTrigger value={MODEL_PROMPTS} className="flex-none px-3 py-1.5">
                <Library aria-hidden />
                {t("modelPrompts")}
              </TabsTrigger>
              <TabsTrigger value={PROMPT_RULES_TARGET} className="flex-none px-3 py-1.5">
                <FileText aria-hidden />
                {t(project ? "projectRulesTab" : "personalRules")}
              </TabsTrigger>
              {project && resolved.isRemoteTarget && (
                <TabsTrigger value={HOST_RULES} className="flex-none px-3 py-1.5">
                  <ShieldCheck aria-hidden />
                  {t("remotePersonalRules")}
                </TabsTrigger>
              )}
            </TabsList>
          </div>
          <TabsContent value={PROMPT_RULES_TARGET} className="min-w-0">
            <PromptRuleEditor
              key={`${selectedKey}:${directory ?? ""}`}
              service={services.fileService}
              directory={directory}
              openGenerator={
                project && directory === project.workspacePath ? openGenerator : undefined
              }
            />
          </TabsContent>
          {project && resolved.isRemoteTarget && (
            <TabsContent value={HOST_RULES} className="min-w-0">
              <PromptRuleEditor key={`${selectedKey}:host-rules`} service={services.fileService} />
            </TabsContent>
          )}
          <TabsContent value={MODEL_PROMPTS} className="min-w-0 space-y-4">
            {library ? (
              <PromptLibraryManager
                key={selectedKey}
                library={library}
                project={selectedKey}
                modelService={services.modelSelectionService}
                change={(update) => change(library.revision, update)}
              />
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
            )}
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
