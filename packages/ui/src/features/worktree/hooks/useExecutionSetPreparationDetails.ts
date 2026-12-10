import { useEffect, useState } from "react";
import {
  executionSetRepositoryViewsSchema,
  type ExecutionSetRepositoryView,
  type ExecutionSetSnapshot,
} from "@lcode/shared";
import { useServices } from "@/shared/hooks/useServices.js";

/** 仅查询工作集所属绑定；不从源目录猜测日志，也不在读取失败时重发准备命令。 */
export function useExecutionSetPreparationDetails(
  snapshot: ExecutionSetSnapshot,
  expanded: boolean,
) {
  const { projectExecutionSetService: service } = useServices();
  const { workspacePath, workspaceIdentity } = snapshot.origin;
  const [refreshRevision, setRefreshRevision] = useState(0);
  const queryKey = JSON.stringify([
    workspaceIdentity?.trim() || workspacePath,
    snapshot.id,
    snapshot.revision,
    refreshRevision,
  ]);
  const [result, setResult] = useState<{
    key: string;
    service: typeof service;
    views: ExecutionSetRepositoryView[];
    error?: string;
  }>();
  useEffect(() => {
    if (!expanded || !service) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void service
      .bindings({ workspacePath, workspaceIdentity, executionSetId: snapshot.id })
      .then((value) => {
        const views = executionSetRepositoryViewsSchema.parse(value);
        if (active) {
          setResult({ key: queryKey, service, views });
          if (
            views.some(
              (view) =>
                view.binding?.recovery &&
                ["repairing", "verifying"].includes(view.binding.recovery.environmentStatus),
            )
          )
            timer = setTimeout(() => {
              if (active) setRefreshRevision((value) => value + 1);
            }, 750);
        }
      })
      .catch((error) => {
        if (active)
          setResult({
            key: queryKey,
            service,
            views: [],
            error: error instanceof Error ? error.message : String(error),
          });
      });
    // 切换 Host/identity、工作集或折叠后，旧响应不能覆盖当前查询；重连只读取原 Host 记录。
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [service, workspacePath, workspaceIdentity, snapshot.id, queryKey, expanded]);
  const current =
    expanded && result?.key === queryKey && result.service === service ? result : undefined;
  return {
    views: current?.views ?? [],
    error: current?.error,
    pending: expanded && Boolean(service) && !current,
    available: Boolean(service),
    refresh: () => setRefreshRevision((value) => value + 1),
  };
}
