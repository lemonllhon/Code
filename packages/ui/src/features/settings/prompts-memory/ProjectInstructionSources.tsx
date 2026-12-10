import { FileText, FolderOpen } from "lucide-react";
import { projectContextForDefinition, resolveWorkspaceKey } from "@lcode/shared";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import type { SessionConfigurationProject } from "@/features/settings/prompts-memory/hooks/useSessionConfigurationProjects.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { getPathLeaf } from "@/shared/lib/path.js";
import { ProjectRuleFile, type RuleDirectory } from "./ProjectRuleFile.js";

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
          source={main}
          primary
          shared={otherSources.has(resolveWorkspaceKey(main))}
          openGenerator={main.workspacePath === project.workspacePath ? openGenerator : undefined}
        />
      </TabsContent>
      <TabsContent value="members" className="min-w-0">
        {members.length ? (
          <ul
            aria-label={t("memberRules")}
            className="divide-y divide-border overflow-hidden rounded-xl border border-card-border bg-card"
          >
            {members.map((source) => {
              const key = resolveWorkspaceKey(source);
              return (
                <li key={key}>
                  <ProjectRuleFile source={source} shared={otherSources.has(key)} />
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
