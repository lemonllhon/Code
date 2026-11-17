import type { WorktreeBinding } from "@lcode/services";
import { executionSetRepositoryPlans } from "@lcode/shared";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import type {
  SidebarExecutionSetEntry,
  SidebarExecutionSetsResult,
} from "@/hooks/useSidebarExecutionSets.js";
import { useDeleteExecutionSets } from "@/hooks/useDeleteExecutionSets.js";
import { useOpenWorktreeSettings } from "@/hooks/useOpenWorktreeSettings.js";
import { filterManagementExecutionSets } from "@/lib/worktreeManagementProjects.js";
import { WorktreeSettingsList } from "./WorktreeSettingsList.js";

/** 列表操作通过原生命周期 owner 执行，成员工作树的删除统一转交整个工作集。 */
export function WorktreeSettingsResources(props: {
  bindings: WorktreeBinding[];
  executionSets: SidebarExecutionSetsResult;
  project?: WorkspaceTabState;
  hostScope: boolean;
  search: string;
  onSearch(value: string): void;
  loading: boolean;
  section: "worktrees" | "environments";
  onSelect(binding: WorktreeBinding): void;
  onSelectExecutionSet(entry: SidebarExecutionSetEntry): void;
}) {
  const { executionSets, project, hostScope, section } = props;
  const deletion = useDeleteExecutionSets(executionSets);
  const openSettings = useOpenWorktreeSettings();
  const ownerSet = (binding: WorktreeBinding) => {
    const owner = binding.ownerRef;
    return owner?.kind === "executionSet"
      ? executionSets.entries.find(
          (entry) =>
            entry.snapshot.id === owner.executionSetId &&
            executionSetRepositoryPlans(entry.snapshot).some(
              (plan) =>
                plan.bindingId === binding.id && plan.commonDirectory === binding.commonDirectory,
            ),
        )
      : undefined;
  };
  return (
    <>
      {deletion.result ? (
        <p role="status" className="text-ui-sm text-foreground-subtle">
          {deletion.result}
        </p>
      ) : null}
      {deletion.error ? (
        <p role="alert" className="whitespace-pre-line break-words text-ui-sm text-destructive">
          {deletion.error}
        </p>
      ) : null}
      <WorktreeSettingsList
        {...props}
        executionSets={
          section === "worktrees"
            ? filterManagementExecutionSets(executionSets.entries, project, hostScope)
            : []
        }
        canDeleteExecutionSet={(entry) => !deletion.pending && deletion.available(entry)}
        onDeleteExecutionSet={(entry) => void deletion.run([entry])}
        canDeleteBinding={(binding) => {
          const owner = ownerSet(binding);
          return (
            !deletion.pending &&
            !binding.external &&
            (binding.ownerRef?.kind !== "executionSet" ||
              Boolean(owner && deletion.available(owner)))
          );
        }}
        onDeleteBinding={(binding) => {
          const owner = ownerSet(binding);
          if (owner) void deletion.run([owner]);
          else
            openSettings({
              workspacePath: binding.originalWorkspacePath,
              workspaceIdentity: binding.originalWorkspaceIdentity,
              localProjectId: binding.projectId,
              bindingId: binding.id,
              action: "delete",
            });
        }}
      />
    </>
  );
}
