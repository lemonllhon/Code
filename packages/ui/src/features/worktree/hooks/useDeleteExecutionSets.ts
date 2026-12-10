import { useEffect, useRef, useState } from "react";
import { executionSetResourcePlans, replaceRemoteWorkspaceIdentityPath } from "@lcode/shared";
import { useConfirmDialog } from "@/shared/hooks/useConfirmDialog.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { useSidebarText } from "@/features/sidebar/tree/sidebarText.js";
import { scopeKey } from "@/features/sidebar/tree/sidebarReferences.js";
import { executionSetManagementSessions } from "@/features/worktree/model/executionSetManagement.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";
import type {
  SidebarExecutionSetEntry,
  SidebarExecutionSetsResult,
} from "@/features/sidebar/hooks/useSidebarExecutionSets.js";

/** 只保留确认和在途命令，删除事实与可重试 journal 始终读取原 Host owner。 */
export function useDeleteExecutionSets(sets: SidebarExecutionSetsResult) {
  const confirm = useConfirmDialog(),
    text = useSidebarText();
  const { intl } = useLCodeIntl();
  const [result, setResult] = useState("");
  const [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const admission = useRef(false);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [sets.refresh],
  );
  const operations = useRef(new Map<string, string>());
  const available = (entry: SidebarExecutionSetEntry) =>
    sets.deletion.includes(scopeKey(entry.origin)) &&
    Boolean(sets.lookup.get(scopeKey(entry.origin))?.services.projectExecutionSetService?.delete);
  const run = async (entries: SidebarExecutionSetEntry[]) => {
    if (admission.current || !entries.length) return;
    const ticket = generation.current;
    admission.current = true;
    try {
      if (
        !(await confirm({
          title: text("deleteExecutionSet"),
          description: `${entries.map(({ snapshot }) => `${snapshot.name} · ${intl.formatMessage({ id: "worktree.set.chatCount" }, { count: executionSetManagementSessions(snapshot).length })}`).join("\n")}\n${text("deleteSetHint")}`,
          confirmLabel: `${text("deleteExecutionSet")} (${entries.length})`,
          cancelLabel: text("cancel"),
          confirmVariant: "destructive",
          showKeyboardHints: false,
          testId: "execution-set-delete-confirm",
        }))
      )
        return;
      if (ticket !== generation.current) return;
      setPending(true);
      setError("");
      setResult("");
      const failures: string[] = [];
      for (const entry of entries) {
        const { origin, snapshot } = entry;
        const key = `${scopeKey(origin)}:${snapshot.id}`;
        const operationId =
          snapshot.deletion?.operationId ?? operations.current.get(key) ?? crypto.randomUUID();
        operations.current.set(key, operationId);
        try {
          const service = sets.lookup.get(scopeKey(origin))?.services.projectExecutionSetService;
          if (!available(entry) || !service?.delete) throw new Error(text("offline"));
          await service.delete({
            workspacePath: origin.workspacePath,
            workspaceIdentity: origin.workspaceIdentity,
            executionSetId: snapshot.id,
            expectedRevision: snapshot.revision,
            operationId,
          });
          operations.current.delete(key);
        } catch (failure) {
          failures.push(
            `${snapshot.name}: ${failure instanceof Error ? failure.message : String(failure)}`,
          );
        } finally {
          // 工作集事件不等于成员 binding 列表刷新；每个实际来源都走既有失效通道，不能遗留已删除树。
          const lifecycle = useWorktreeLifecycleStore.getState();
          lifecycle.invalidate(origin.workspacePath, origin.workspaceIdentity);
          for (const plan of executionSetResourcePlans(snapshot))
            lifecycle.invalidate(
              plan.repositoryRoot,
              origin.workspaceIdentity
                ? (replaceRemoteWorkspaceIdentityPath(
                    origin.workspaceIdentity,
                    plan.repositoryRoot,
                  ) ?? undefined)
                : undefined,
            );
        }
      }
      if (ticket === generation.current) {
        setError(failures.join("\n"));
        setResult(
          intl.formatMessage(
            { id: "worktree.set.deletionResult" },
            { deleted: entries.length - failures.length, failed: failures.length },
          ),
        );
        // 确认后的命令继续由原 Host 完成；切换项目后不能再用旧 hook 的 scope 重写新列表。
        await sets.refresh();
      }
    } catch (failure) {
      if (ticket === generation.current)
        setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      admission.current = false;
      setPending(false);
    }
  };
  return { run, pending, error, result, available };
}
