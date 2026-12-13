import { FileText, FolderOpen } from "lucide-react";
import {
  projectContextForDefinition,
  resolveWorkspaceKey,
  supportsProjectCombinationRule,
} from "@lcode/shared";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import type { SessionConfigurationProject } from "@/features/settings/prompts-memory/hooks/useSessionConfigurationProjects.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getPathLeaf } from "@/shared/lib/path.js";
import { CombinationRuleEditor } from "./CombinationRuleEditor.js";
import { useRuleDirectoryService, type RuleDirectory } from "./hooks/useRuleDirectoryService.js";
import { ProjectRuleFile } from "./ProjectRuleFile.js";

function getProjectSources(project: SessionConfigurationProject): RuleDirectory[] {
  return project.definition
    ? projectContextForDefinition(project.definition, project).members
    : [project];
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
  const origin = useRuleDirectoryService(project);
  const suggestionService = origin.unavailable ? undefined : origin.service;
  const members = getProjectSources(project);
  const first = members[0];
  const collaboration = project.definition && supportsProjectCombinationRule(project.definition);
  const main: RuleDirectory =
    directory && directory !== project.workspacePath
      ? {
          ...project,
          memberRoot: project.workspacePath,
          workspacePath: directory,
          label: getPathLeaf(directory) || directory,
        }
      : (first ?? project);
  const otherSources = new Set(
    allProjects
      .filter((item) => item !== project)
      .flatMap(getProjectSources)
      .map(resolveWorkspaceKey),
  );

  return (
    <Tabs defaultValue="automatic" className="min-w-0 gap-3">
      <div className="border-b border-border">
        <TabsList
          variant="line"
          aria-label={t("projectRules")}
          className="max-w-full flex-wrap justify-start gap-x-3 [&>[role=tab]]:after:transition-none"
        >
          <TabsTrigger value="automatic" className="flex-none px-2 py-1 text-ui-sm">
            <FileText aria-hidden />
            {t("automaticRules")}
          </TabsTrigger>
          <TabsTrigger value="members" className="flex-none px-2 py-1 text-ui-sm">
            <FolderOpen aria-hidden />
            {t("memberRules")}
          </TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="automatic" className="min-w-0">
        <ProjectRuleFile
          key={JSON.stringify([
            project.definition?.id,
            main.memberId,
            resolveWorkspaceKey(main),
            main.source?.kind === "remote" ? main.source.deviceId : undefined,
          ])}
          suggestionService={suggestionService}
          projectId={project.definition?.id}
          source={main}
          primary
          shared={otherSources.has(resolveWorkspaceKey(main))}
          openGenerator={main.workspacePath === project.workspacePath ? openGenerator : undefined}
        />
        {collaboration && project.definition && (
          <CombinationRuleEditor key={project.definition.id} project={project.definition} />
        )}
      </TabsContent>
      <TabsContent value="members" className="min-w-0 space-y-2">
        <p className="text-ui-sm text-foreground-subtle">
          {members.length <= 1 ? t("singleMemberRulesHint") : t("memberRulesHint")}
          {collaboration && <> {t("collaborationRulesLocation")}</>}
        </p>
        {members.length ? (
          <ul
            aria-label={t("memberRules")}
            className="divide-y divide-border overflow-hidden rounded-xl border border-card-border bg-card"
          >
            {members.map((source) => {
              const key = resolveWorkspaceKey(source);
              return (
                <li
                  key={JSON.stringify([
                    project.definition?.id,
                    source.memberId,
                    key,
                    source.source?.kind === "remote" ? source.source.deviceId : undefined,
                  ])}
                >
                  <ProjectRuleFile
                    suggestionService={suggestionService}
                    projectId={project.definition?.id}
                    source={source}
                    primaryMember={source === first}
                    shared={otherSources.has(key)}
                  />
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="flex items-center gap-2 rounded-xl border border-card-border bg-card px-4 py-3 text-ui-sm text-foreground-subtle">
            <FolderOpen aria-hidden className="size-4 shrink-0" />
            {t("noRuleMembers")}
          </p>
        )}
      </TabsContent>
    </Tabs>
  );
}
