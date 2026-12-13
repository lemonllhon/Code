import type { ProjectDefinition } from "@lcode/shared";
import { Button } from "@/components/ui/button.js";
import type { SidebarProjectEditorTarget as ProjectTarget } from "@/features/sidebar/hooks/useSidebarOrganization.js";
import {
  formatProjectMemberPurpose,
  useProjectEditorText,
  useProjectRoleText,
} from "./projectEditorText.js";
import { useSidebarText } from "./sidebarText.js";

export function SidebarProjectConflictAlert({
  error,
  latest,
  draftId,
  hasDraft,
  target,
  onReviewLatest,
  onEditProject,
  onReload,
}: {
  error: string;
  latest: ProjectDefinition | null | undefined;
  draftId?: string;
  hasDraft: boolean;
  target: ProjectTarget;
  onReviewLatest: () => void;
  onEditProject: (next: ProjectTarget | null, expected?: ProjectTarget) => void;
  onReload: () => void;
}) {
  const text = useProjectEditorText();
  const roleText = useProjectRoleText();
  const sidebar = useSidebarText();
  return (
    <div
      className="space-y-2 rounded-lg border border-border bg-surface p-3 text-ui-sm"
      role="alert"
    >
      <p className="whitespace-pre-wrap break-words">{error}</p>
      {latest ? (
        <div className="space-y-2" data-testid="project-conflict-latest">
          <p>
            {text("latest")}: {latest.name} · {latest.sourceFolderPaths.length} {text("affected")}
          </p>
          <p className="whitespace-pre-wrap break-words">{latest.description}</p>
          <ul className="max-h-48 space-y-2 overflow-y-auto rounded-lg border border-border p-2">
            {[
              ...(latest.members ??
                latest.sourceFolderPaths.map((path) => ({
                  id: path,
                  path,
                  label: "",
                  role: "",
                  description: "",
                  enabled: true,
                }))),
            ]
              .sort(
                (a, b) =>
                  (latest.memberOrder?.indexOf(a.id) ?? 0) -
                  (latest.memberOrder?.indexOf(b.id) ?? 0),
              )
              .map((member) => (
                <li key={member.id} className="space-y-1 break-words">
                  <p className="font-medium">{member.path.split(/[\\/]/).filter(Boolean).at(-1)}</p>
                  <p className="break-all text-foreground-subtle">{member.path}</p>
                  {member.description || member.role ? (
                    <p className="whitespace-pre-wrap">
                      {formatProjectMemberPurpose(member, roleText)}
                    </p>
                  ) : null}
                  <p className="text-foreground-subtle">
                    {text("defaultMember")} · {text(member.enabled ? "included" : "excluded")}
                  </p>
                </li>
              ))}
          </ul>
          {latest.id === draftId ? (
            <Button variant="outline" size="sm" onClick={onReviewLatest}>
              {sidebar("reviewLatest")}
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                onEditProject({
                  ...target,
                  localProjectId: latest.id,
                  label: latest.name,
                })
              }
            >
              {text("editExisting")}
            </Button>
          )}
        </div>
      ) : latest === null ? (
        <p>{text("missing")}</p>
      ) : !hasDraft ? (
        <Button variant="outline" onClick={onReload}>
          {text("reload")}
        </Button>
      ) : null}
    </div>
  );
}
