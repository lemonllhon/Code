import { useState } from "react";
import type { PromptEntry, PromptLibraryChange } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { useServices } from "@/hooks/useServices.js";
import {
  useSessionConfigurationProjects,
  type SessionConfigurationProject,
} from "@/hooks/useSessionConfigurationProjects.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { usePromptSettingsTarget } from "@/hooks/useOpenPromptSettings.js";
import { usePromptLibrary } from "@/hooks/usePromptLibrary.js";
import { useOptionalTabStore } from "@/store/TabStoreProvider.js";
import { useLCodeSessionStore } from "@/store/lcodeSessionStore.js";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { formatRemoteWorkspaceTargetSubtitle } from "@/lib/remoteWorkspaceHistory.js";
import { PromptRuleEditor } from "./PromptRuleEditor.js";
import { PromptEntryEditor, PromptSelect } from "./PromptEntryEditor.js";

const RULES = "rules";
const HOST_RULES = "host-rules";
const NEW = "new";
const projectKey = (project: SessionConfigurationProject) =>
  project.workspaceIdentity?.trim() || project.workspacePath;

function PromptFolders({
  prompts,
  depth,
  current,
  select,
}: {
  prompts: PromptEntry[];
  depth: number;
  current: string;
  select(id: string): void;
}) {
  const groups = new Map<string, PromptEntry[]>();
  const entries: PromptEntry[] = [];
  for (const prompt of prompts) {
    const folder = prompt.folders[depth];
    if (!folder) {
      entries.push(prompt);
      continue;
    }
    const children = groups.get(folder) ?? [];
    children.push(prompt);
    groups.set(folder, children);
  }
  return (
    <ul className="space-y-1">
      {entries.map((entry) => (
        <li key={entry.id}>
          <Button
            size="sm"
            variant="ghost"
            aria-current={current === entry.id}
            className="w-full justify-start aria-current:bg-selected"
            onClick={() => select(entry.id)}
          >
            <span className="truncate">{entry.title}</span>
          </Button>
        </li>
      ))}
      {[...groups]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([folder, children]) => (
          <li key={folder}>
            <details open>
              <summary className="rounded-md px-2 py-1 text-ui-sm text-foreground-subtle">
                {folder}
              </summary>
              <div className="ms-3">
                <PromptFolders
                  prompts={children}
                  depth={depth + 1}
                  current={current}
                  select={select}
                />
              </div>
            </details>
          </li>
        ))}
    </ul>
  );
}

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
  const current = target?.promptId ?? RULES;
  const prompts = (library?.prompts ?? []).filter(
    (entry) => !entry.archived && (!entry.project || entry.project === selectedKey),
  );
  const prompt = prompts.find((entry) => entry.id === current);
  const [mutationError, setMutationError] = useState<{ key: string; text: string }>();
  const [pending, setPending] = useState(false);
  const select = (promptId: string) =>
    usePromptSettingsTarget.setState({
      target: { project: selectedKey, promptId, workingDirectory: target?.workingDirectory },
    });

  async function mutate(update: PromptLibraryChange) {
    if (!library) return false;
    setPending(true);
    setMutationError(undefined);
    try {
      const saved = await change(library.revision, update);
      const activeTarget = usePromptSettingsTarget.getState().target;
      if (
        (activeTarget?.project ?? "") !== selectedKey ||
        (activeTarget?.promptId ?? RULES) !== current
      )
        return true;
      if (update.kind === "savePrompt" && !update.id) select(saved.prompts.at(-1)!.id);
      if (update.kind === "archivePrompt") select(RULES);
      return true;
    } catch (cause) {
      setMutationError({ key: selectedKey, text: String(cause) });
      return false;
    } finally {
      setPending(false);
    }
  }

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
        <div className="grid min-w-0 gap-4 md:grid-cols-[12rem_minmax(0,1fr)]">
          <nav aria-label={t("library")} className="space-y-2">
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start aria-current:bg-selected"
              aria-current={current === RULES}
              onClick={() => select(RULES)}
            >
              AGENTS.md
            </Button>
            {project && resolved.isRemoteTarget && (
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start aria-current:bg-selected"
                aria-current={current === HOST_RULES}
                onClick={() => select(HOST_RULES)}
              >
                {t("remotePersonalRules")}
              </Button>
            )}
            <div className="flex flex-wrap items-center justify-between gap-1 border-t border-border pt-2">
              <h3 className="text-ui-sm font-medium">{t("library")}</h3>
              <Button variant="outline" size="xs" onClick={() => select(NEW)} disabled={!library}>
                {t("new")}
              </Button>
            </div>
            <PromptFolders prompts={prompts} depth={0} current={current} select={select} />
          </nav>
          <div className="min-w-0 space-y-3">
            {current === RULES && (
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
            {library && (current === NEW || prompt) && (
              <PromptEntryEditor
                key={`${selectedKey}:${current}`}
                prompt={prompt}
                project={selectedKey}
                plans={library.plans.filter((item) => item.promptId === prompt?.id)}
                modelService={services.modelSelectionService}
                mutate={mutate}
                pending={pending}
              />
            )}
            {(error || mutationError?.key === selectedKey) && (
              <div className="space-y-2">
                <p role="alert" className="break-words text-ui-sm text-destructive">
                  {error || mutationError?.text}
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setMutationError(undefined);
                    refresh();
                  }}
                >
                  {t("reload")}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
