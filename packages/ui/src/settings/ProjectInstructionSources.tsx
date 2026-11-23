import { useState } from "react";
import {
  projectContextForDefinition,
  replaceRemoteWorkspaceIdentityPath,
  resolveWorkspaceKey,
} from "@lcode/shared";
import type { SessionConfigurationProject } from "@/hooks/useSessionConfigurationProjects.js";
import {
  useBaseWorkspaceServices,
  useWorkspaceServicesResolution,
} from "@/hooks/useWorkspaceServices.js";
import { useRemoteWorkspaceSessionStore } from "@/store/remoteWorkspaceSessionStore.js";
import { useLCodeIntl } from "@/i18n/IntlProvider.js";
import { getPathLeaf } from "@/lib/path.js";
import { formatRemoteWorkspaceTargetSubtitle } from "@/lib/remoteWorkspaceHistory.js";
import { PromptRuleEditor } from "./PromptRuleEditor.js";

type DirectorySource = { workspacePath: string; workspaceIdentity?: string; label: string };

function getProjectSources(project: SessionConfigurationProject): DirectorySource[] {
  if (!project.definition) return [project];
  return projectContextForDefinition(project.definition, project).members;
}

export function ProjectInstructionSources({
  project,
  allProjects,
  directory,
  openGenerator,
}: {
  project: SessionConfigurationProject;
  allProjects: SessionConfigurationProject[];
  directory?: string;
  openGenerator?: () => boolean;
}) {
  const { intl } = useLCodeIntl();
  const t = (key: string) => intl.formatMessage({ id: `settings.prompts.${key}` });
  const [showMembers, setShowMembers] = useState(false);
  const [openMember, setOpenMember] = useState<string>();
  const [first, ...members] = getProjectSources(project);
  const main =
    directory && directory !== project.workspacePath
      ? { ...project, workspacePath: directory, label: getPathLeaf(directory) || directory }
      : (first ?? project);
  const otherSources = new Set(
    allProjects
      .filter((item) => item !== project)
      .flatMap(getProjectSources)
      .map(resolveWorkspaceKey),
  );
  return (
    <section aria-label={t("automaticRules")} className="min-w-0 space-y-3">
      <h3 className="text-ui-base font-semibold">{t("automaticRules")}</h3>
      <RuleSource
        source={main}
        openGenerator={main.workspacePath === project.workspacePath ? openGenerator : undefined}
        shared={otherSources.has(resolveWorkspaceKey(main))}
      />
      {members.length > 0 && (
        <details onToggle={(event) => setShowMembers(event.currentTarget.open)}>
          <summary className="cursor-pointer text-ui-sm font-medium">{t("memberRules")}</summary>
          {showMembers && (
            <div className="mt-2 space-y-2">
              {members.map((source) => {
                const key = resolveWorkspaceKey(source);
                return (
                  <details
                    key={key}
                    open={openMember === key}
                    onToggle={(event) => {
                      const open = event.currentTarget.open;
                      setOpenMember((selected) =>
                        open ? key : selected === key ? undefined : selected,
                      );
                    }}
                  >
                    <summary className="cursor-pointer wrap-anywhere text-ui-sm">
                      {source.label || getPathLeaf(source.workspacePath) || source.workspacePath}
                    </summary>
                    {openMember === key && (
                      <div className="mt-2">
                        <RuleSource source={source} shared={otherSources.has(key)} />
                      </div>
                    )}
                  </details>
                );
              })}
            </div>
          )}
        </details>
      )}
    </section>
  );
}

function RuleSource({
  source,
  openGenerator,
  shared,
}: {
  source: DirectorySource;
  openGenerator?: () => boolean;
  shared: boolean;
}) {
  const { intl } = useLCodeIntl();
  const base = useBaseWorkspaceServices();
  const environment = (identity?: string) =>
    identity ? (replaceRemoteWorkspaceIdentityPath(identity, "/") ?? identity) : undefined;
  const remoteEnvironment = environment(source.workspaceIdentity);
  const attachment = useRemoteWorkspaceSessionStore((state) =>
    remoteEnvironment
      ? Object.values(state.sessionsById).find(
          (session) => environment(session.workspaceIdentity) === remoteEnvironment,
        )
      : undefined,
  );
  const resolution = useWorkspaceServicesResolution(
    source.workspacePath,
    attachment?.sessionId,
    source.workspaceIdentity,
    attachment?.target,
  );
  const remote = Boolean(remoteEnvironment);
  const service = remote ? resolution.services.fileService : base.fileService;
  return (
    <div className="space-y-2">
      <p className="wrap-anywhere text-ui-xs text-foreground-subtle">
        {attachment?.target
          ? formatRemoteWorkspaceTargetSubtitle(attachment.target)
          : (remoteEnvironment ?? intl.formatMessage({ id: "settings.prompts.localEnvironment" }))}
        {" · "}
        {source.workspacePath}
      </p>
      {remote && !resolution.rpcReady ? (
        <p role="status" className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "settings.prompts.ruleStatus.unavailable" })}
        </p>
      ) : (
        <PromptRuleEditor
          service={service}
          directory={source.workspacePath}
          sharedRules={shared}
          automaticPreview
          openGenerator={openGenerator}
        />
      )}
    </div>
  );
}
