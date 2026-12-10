import { useEffect, useRef, useState } from "react";
import type { WorktreeBinding } from "@lcode/services";
import { useServices } from "@/shared/hooks/useServices.js";
import { getErrorMessage } from "@/shared/lib/errorMessage.js";
import { worktreeBindingAnnouncementSignature } from "@/features/worktree/model/worktreeSidebar.js";
import { useWorktreeLifecycleStore } from "@/features/worktree/store/worktreeLifecycleStore.js";

const PREPARATION_POLL_MS = 750;
const MAX_READ_RETRY_MS = 12_000;

/** 轮询只读取 Host 持久事实；不以经过时间推进阶段，也不重放创建或首条输入。 */
export function useWorktreePreparation(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  requestId: string | undefined,
  taskId?: string,
  pending = false,
  bindingId?: string,
) {
  const { worktreeService } = useServices();
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const lifecycleRevision = useWorktreeLifecycleStore((state) =>
    taskId && !requestId && !bindingId ? (state.revisions[workspaceKey] ?? 0) : 0,
  );
  const scope = JSON.stringify([workspaceKey, requestId, taskId, bindingId]);
  const [state, setState] = useState<{
    scope: string;
    binding: WorktreeBinding | null;
    error?: string;
  }>({ scope, binding: null });
  const ticket = useRef(0);
  const [revision, setRevision] = useState(0);
  // 创建路径没有管理动作可挂失效通知：这里在首次读到 binding 或状态迁移时广播一次，
  // 侧栏工作树列表才会在准备完成前后自动收敛，不必等用户点刷新。签名相同即不重复广播，
  // 否则 750ms 轮询会退化成持续刷新。
  const announcedSignatureRef = useRef<string | null>(null);
  useEffect(() => {
    const own = ++ticket.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let preparationActive = false;
    let delay = PREPARATION_POLL_MS;
    const read = async () => {
      if ((!requestId && !taskId && !bindingId) || !worktreeService) return;
      try {
        const binding = await worktreeService.getBinding({
          workspacePath,
          workspaceIdentity,
          ...(bindingId ? { bindingId } : { requestId, taskId }),
        });
        if (ticket.current !== own) return;
        setState({ scope, binding });
        const ownerPath = binding?.originalWorkspacePath ?? workspacePath;
        const ownerIdentity = binding?.originalWorkspaceIdentity ?? workspaceIdentity;
        const announcement = worktreeBindingAnnouncementSignature(
          ownerIdentity?.trim() || ownerPath,
          binding,
        );
        if (announcement !== announcedSignatureRef.current) {
          announcedSignatureRef.current = announcement;
          if (announcement)
            useWorktreeLifecycleStore.getState().invalidate(ownerPath, ownerIdentity);
        }
        // 历史会话没有绑定是有效结果，原来会被当成创建中而永久查询。只有在途请求或真实准备继续。
        // 同一 commandId 重试可先读到旧失败快照，pending 仍保留查询资格。
        preparationActive =
          binding?.status === "preparing" ||
          Boolean(
            binding?.recovery &&
            ["repairing", "verifying"].includes(binding.recovery.environmentStatus),
          );
        delay = PREPARATION_POLL_MS;
      } catch (reason) {
        if (ticket.current !== own) return;
        setState((value) => ({
          scope,
          binding: value.scope === scope ? value.binding : null,
          error: getErrorMessage(reason),
        }));
        delay = Math.min(delay * 2, MAX_READ_RETRY_MS);
      }
      if ((pending || preparationActive) && ticket.current === own)
        timer = setTimeout(() => void read(), delay);
    };
    void read();
    return () => {
      ++ticket.current;
      clearTimeout(timer);
    };
  }, [
    scope,
    requestId,
    taskId,
    pending,
    workspacePath,
    workspaceIdentity,
    worktreeService,
    revision,
    lifecycleRevision,
    bindingId,
  ]);
  return {
    ...(state.scope === scope ? state : { scope, binding: null, error: undefined }),
    refresh: () => setRevision((value) => value + 1),
  };
}
