import { Button } from "@/components/ui/button.js";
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
import { PromptSelect } from "./PromptEntryEditor.js";
import { PromptLibraryManager } from "./PromptLibraryManager.js";

const HOST_RULES = "host-rules";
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
  const showRules = current === PROMPT_RULES_TARGET || current === HOST_RULES;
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
    <div className="min-w-0 space-y-4" data-testid="settings-prompts">
      <div className="flex flex-wrap items-center gap-2">
        <PromptSelect
          label={t("scope")}
          value={selectedKey}
          options={options}
          onChange={(key) => usePromptSettingsTarget.setState({ target: { project: key } })}
        />
        <p className="break-all text-ui-sm text-foreground-subtle">
          {project
            ? intl.formatMessage(
                { id: "settings.prompts.projectHost" },
                { path: directory ?? project.workspacePath },
              )
            : !selectedKey
              ? t("personalHost")
              : null}
        </p>
        {project && directory !== project.workspacePath && (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              usePromptSettingsTarget.setState({
                target: { project: selectedKey, promptId: target?.promptId },
              })
            }
          >
            {t("projectRoot")}
          </Button>
        )}
      </div>
      {!enabled ? (
        <p role="status" className="text-ui-sm">
          {t("offline")}
        </p>
      ) : (
        <>
          <nav aria-label={t("title")} className="flex flex-wrap gap-2 border-b border-border pb-2">
            <Button
              size="sm"
              variant={showRules ? "ghost" : "secondary"}
              aria-pressed={!showRules}
              onClick={() => select()}
            >
              {t("library")}
            </Button>
            <Button
              size="sm"
              variant={current === PROMPT_RULES_TARGET ? "secondary" : "ghost"}
              aria-pressed={current === PROMPT_RULES_TARGET}
              onClick={() => select(PROMPT_RULES_TARGET)}
            >
              AGENTS.md
            </Button>
            {project && resolved.isRemoteTarget && (
              <Button
                size="sm"
                variant={current === HOST_RULES ? "secondary" : "ghost"}
                aria-pressed={current === HOST_RULES}
                onClick={() => select(HOST_RULES)}
              >
                {t("remotePersonalRules")}
              </Button>
            )}
          </nav>
          {current === PROMPT_RULES_TARGET && (
            <PromptRuleEditor
              key={`${selectedKey}:${directory ?? ""}`}
              service={services.fileService}
              directory={directory}
              openGenerator={
                project && directory === project.workspacePath ? openGenerator : undefined
              }
            />
          )}
          {current === HOST_RULES && (
            <PromptRuleEditor key={`${selectedKey}:host-rules`} service={services.fileService} />
          )}
          {!showRules &&
            (library ? (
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
            ))}
        </>
      )}
    </div>
  );
}
