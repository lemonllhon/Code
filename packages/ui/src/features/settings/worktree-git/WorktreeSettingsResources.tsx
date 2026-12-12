import type { WorktreeBinding } from "@lcode/services";
import { executionSetResourcePlans } from "@lcode/shared";
import type { WorkspaceTabState } from "@/features/app-shell/store/tabStore.js";
import type {
  SidebarExecutionSetEntry,
  SidebarExecutionSetsResult,
} from "@/features/sidebar/hooks/useSidebarExecutionSets.js";
import { useDeleteExecutionSets } from "@/features/worktree/hooks/useDeleteExecutionSets.js";
import { useOpenWorktreeSettings } from "@/features/settings/worktree-git/hooks/useOpenWorktreeSettings.js";
import { filterManagementExecutionSets } from "@/features/worktree/model/worktreeManagementProjects.js";
import { WorktreeSettingsList } from "./WorktreeSettingsList.js";
import type { useWorktreeManagement } from "@/features/worktree/hooks/useWorktreeManagement.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { Button } from "@/components/ui/button.js";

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
  resourceView: "worktrees" | "executionSets";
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
            executionSetResourcePlans(entry.snapshot).some(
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
        bindings={props.resourceView === "executionSets" ? [] : props.bindings}
        ownerSet={ownerSet}
        showExecutionSets={props.resourceView === "executionSets"}
        executionSets={
          section === "worktrees"
            ? filterManagementExecutionSets(executionSets.entries, project, hostScope)
            : []
        }
        canDeleteExecutionSet={(entry) => !deletion.pending && deletion.available(entry)}
        onDeleteExecutionSet={(entry) => void deletion.run([entry])}
        canDeleteBinding={(binding) => {
          return (
            !deletion.pending && !binding.external && binding.ownerRef?.kind !== "executionSet"
          );
        }}
        onDeleteBinding={(binding) => {
          const owner = ownerSet(binding);
          if (owner) void deletion.run([owner]);
          else
            openSettings({
              workspacePath: binding.originalWorkspacePath,
              workspaceIdentity: binding.originalWorkspaceIdentity,
              localProjectId:
                binding.projectId ?? (!hostScope ? project?.localProjectId : undefined),
              bindingId: binding.id,
              action: "delete",
            });
        }}
      />
    </>
  );
}

export function WorktreeCleanupPreview({
  management,
  hostScope,
  refresh,
}: {
  management: ReturnType<typeof useWorktreeManagement>;
  hostScope: boolean;
  refresh(): Promise<void>;
}) {
  const { intl } = useLCodeIntl();
  const flex = (key: string) => intl.formatMessage({ id: `worktree.flex.${key}` });
  const plan = management.cleanupPlan;
  if (!plan) return null;
  return (
    <section
      className="space-y-2 rounded-xl border border-border p-3 text-ui-sm"
      data-testid="worktree-cleanup-preview"
    >
      <p className="font-medium">{flex("cleanupPreview")}</p>
      <p>{flex(hostScope ? "scope.host" : "scope.project")}</p>
      <ul>
        {plan.candidates.map((item) => (
          <li key={item.id} className="break-all">
            {item.displayName} · {item.workspacePath}
          </li>
        ))}
      </ul>
      {!plan.candidates.length ? <p>{flex("noCandidates")}</p> : null}
      <p>{flex("cleanupHint")}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={management.pending || !plan.candidates.length}
          onClick={() => void management.cleanup().then(refresh)}
        >
          {flex("confirmCleanup")}
        </Button>
        <Button variant="ghost" disabled={management.pending} onClick={management.clearCleanupPlan}>
          {flex("cancel")}
        </Button>
      </div>
    </section>
  );
}
