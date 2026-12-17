import type { IBroadcastService, ILCodeSessionService } from "@lcode/services";
import { logger } from "@/shared/lib/logger.js";
import { useLCodeSessionStore } from "@/features/conversation/store/lcodeSessionStore.js";
import { broadcastSkillsChanged } from "./skillsInvalidation.js";

interface DeferredDraftRuntimeChangeParams {
  logScope: string;
  reason: string;
  workspacePath?: string | null;
  workspaceIdentity?: string | null;
  lcodeSessionService: Pick<ILCodeSessionService, "closeSession">;
  broadcastService?: Pick<IBroadcastService, "send">;
  originId?: string;
}

export async function invalidateDeferredDraftSessionForRuntimeChange(
  params: DeferredDraftRuntimeChangeParams,
): Promise<void> {
  if (!params.workspacePath) {
    return;
  }

  const workspaceIdentity = params.workspaceIdentity?.trim() || undefined;
  const store = useLCodeSessionStore.getState();
  const draftSessionId = store.getWorkspaceState(
    params.workspacePath,
    workspaceIdentity,
  ).draftSessionId;
  // protocol-v4 的草稿 session 由 pane 本地预热，draftSessionId 会保持 null。
  // 无论 legacy session 是否存在，都要先发布 workspace 隔离的运行时失效版本。
  store.invalidateDraftRuntime(params.workspacePath, workspaceIdentity);
  if (!draftSessionId) {
    return;
  }

  try {
    await params.lcodeSessionService.closeSession({
      workspacePath: params.workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      sessionId: draftSessionId,
    });
    logger.info(`[${params.logScope}] invalidated deferred draft session after runtime change`, {
      draftSessionId,
      reason: params.reason,
      workspaceIdentity: workspaceIdentity ?? null,
      workspacePath: params.workspacePath,
    });
  } catch (error) {
    logger.warn(`[${params.logScope}] close deferred draft session after runtime change failed`, {
      draftSessionId,
      reason: params.reason,
      workspaceIdentity: workspaceIdentity ?? null,
      workspacePath: params.workspacePath,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function invalidateDeferredDraftSessionForSkillChange(
  params: Omit<DeferredDraftRuntimeChangeParams, "logScope">,
): Promise<void> {
  // 统一发布同窗口与跨窗口技能失效通知，使设置页和已打开的 `/`、`$` 引用面板同步热刷新。
  broadcastSkillsChanged(params.broadcastService, params.workspaceIdentity, params.originId);
  await invalidateDeferredDraftSessionForRuntimeChange({ ...params, logScope: "skills" });
}
