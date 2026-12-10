import { useRef, useState } from "react";
import { ArchiveRestore, Trash2 } from "lucide-react";
import type { ProjectDefinition } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useProjectNavigationActions } from "@/features/sidebar/hooks/useProjectNavigationActions.js";
import { useProjectDeletion } from "@/features/sidebar/hooks/useProjectDeletion.js";
import type { UnifiedSidebarTreeProps } from "./UnifiedSidebarTree.js";
import { logger } from "@/shared/lib/logger.js";
import { useSidebarText } from "./sidebarText.js";
import { ProjectSourceIcon } from "@/features/sidebar/ProjectSourceIcon.js";
import { getProjectSourceKind } from "@/features/sidebar/workspaceProjectMenu.js";

export function ArchivedProjectRow({
  project,
  props,
  showProjectType,
}: {
  project: ProjectDefinition;
  props: UnifiedSidebarTreeProps;
  showProjectType: boolean;
}) {
  const text = useSidebarText();
  const navigateProject = useProjectNavigationActions();
  const target = {
    workspacePath: project.primaryFolderPath,
    workspaceIdentity: project.workspaceIdentity,
    localProjectId: project.id,
    label: project.name,
    projectSourceKind: getProjectSourceKind(project),
  };
  const { deleting, deleteProject, errorMessage } = useProjectDeletion(target, {
    ...props,
    archived: true,
  });
  const pending = useRef(false);
  const [restoring, setRestoring] = useState(false);
  const restore = async () => {
    if (pending.current) return;
    pending.current = true;
    setRestoring(true);
    try {
      await navigateProject(
        {
          workspacePath: project.primaryFolderPath,
          workspaceIdentity: project.workspaceIdentity,
          localProjectId: project.id,
          label: project.name,
        },
        "restore",
      );
    } catch (error) {
      logger.error("[ArchivedProjectRow] 恢复项目失败", { error });
      toast(text("projectActionFailed"), { variant: "warning" });
    } finally {
      pending.current = false;
      setRestoring(false);
    }
  };
  return (
    <li data-testid={`archived-project-${project.id}`} className="min-w-0 rounded-lg px-2 py-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <ProjectSourceIcon kind={getProjectSourceKind(project)} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="min-w-0 truncate text-ui-base">{project.name}</span>
            {showProjectType ? (
              <span className="shrink-0 text-ui-xs text-foreground-subtle">
                {text(project.baseProjectId ? "projectCombination" : "baseProject")}
              </span>
            ) : null}
          </div>
          <div
            className="truncate text-ui-xs text-foreground-subtlest"
            title={project.primaryFolderPath}
          >
            {project.primaryFolderPath}
          </div>
        </div>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={restoring || deleting}
          aria-label={text("restoreProject")}
          onClick={() => void restore()}
        >
          <ArchiveRestore className="size-3.5" />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={restoring || deleting}
          className="text-destructive"
          aria-label={text("deleteProject")}
          onClick={() => void deleteProject()}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
      {errorMessage ? (
        <p role="alert" className="mt-1 break-words text-ui-xs text-destructive">
          {errorMessage}
        </p>
      ) : null}
    </li>
  );
}
