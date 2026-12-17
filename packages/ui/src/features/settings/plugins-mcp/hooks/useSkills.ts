import { useEffect, useMemo, useRef, useState } from "react";
import type { LCodeSkillReferenceCatalogEntry } from "@lcode/shared";
import { subscribeSkillsInvalidated } from "@/features/settings/plugins-mcp/model/skillsInvalidation.js";
import { useWorkspaceServicesResolution } from "@/shared/hooks/useWorkspaceServices.js";
import { logger } from "@/shared/lib/logger.js";

interface ConversationSkillCatalogState {
  skills: LCodeSkillReferenceCatalogEntry[];
  authority: "session" | "workspace" | null;
  loading: boolean;
  error: string | null;
}

interface ScopedConversationSkillCatalogState {
  scope: object | null;
  value: ConversationSkillCatalogState;
}

const EMPTY_STATE: ConversationSkillCatalogState = {
  skills: [],
  authority: null,
  loading: false,
  error: null,
};

const EMPTY_SCOPED_STATE: ScopedConversationSkillCatalogState = {
  scope: null,
  value: EMPTY_STATE,
};

interface UseSkillsOptions {
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string | null;
  enabled: boolean;
  preferredRemoteSessionId?: string;
}

/**
 * Composer 的 Skill catalog。
 * 无 prewarm 的 draft 以 workspace 当前扫描为 authority；prewarm/已有 Session 以对应
 * AgentRuntime 热刷新目录为 authority。workspace/session/remote attachment 切换时用 scope 身份隔离；
 * 同一 scope 内收到技能热更新通知或窗口重聚焦时静默重拉，避免面板闪烁。
 */
export function useSkills(options: UseSkillsOptions): ConversationSkillCatalogState {
  const resolution = useWorkspaceServicesResolution(
    options.workspacePath,
    options.preferredRemoteSessionId,
    options.workspaceIdentity,
  );
  const [scopedState, setScopedState] =
    useState<ScopedConversationSkillCatalogState>(EMPTY_SCOPED_STATE);
  const [runtimeRevision, setRuntimeRevision] = useState(0);
  const [catalogRevision, setCatalogRevision] = useState(0);
  const requestSeqRef = useRef(0);
  const workspaceKey = options.workspaceIdentity?.trim() || options.workspacePath;
  const remoteSessionId =
    resolution.remoteSessionId ?? options.preferredRemoteSessionId ?? undefined;
  const services = resolution.services;
  const rpcReady = resolution.rpcReady;
  const identityKey = `${workspaceKey}|${remoteSessionId ?? "local"}|${options.sessionId ?? "draft"}`;
  const requestKey = `${identityKey}|runtime:${runtimeRevision}|catalog:${catalogRevision}`;

  useEffect(() => {
    if (!options.enabled || !options.sessionId || !rpcReady) return;
    if (!services.lcodeAgentService.onAgentRuntimeRestarted) return;
    const subscription = services.lcodeAgentService.onAgentRuntimeRestarted((event) => {
      if (event.workspaceKey !== workspaceKey) return;
      // runtime 重建后 workspace/session key 不变，显式推进代次使冷恢复后的新 runtime 重拉一次。
      setRuntimeRevision((current) => current + 1);
    });
    return () => subscription.dispose();
  }, [options.enabled, options.sessionId, rpcReady, services, workspaceKey]);

  useEffect(() => {
    if (!options.enabled || !options.workspacePath || !rpcReady) return;
    const bumpCatalog = () => setCatalogRevision((current) => current + 1);
    const unsubscribeInvalidated = subscribeSkillsInvalidated({
      broadcastService: services.broadcastService,
      workspaceIdentity: options.workspaceIdentity,
      onInvalidated: bumpCatalog,
    });
    const handleVisibleOrFocus = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        bumpCatalog();
      }
    };
    window.addEventListener("focus", handleVisibleOrFocus);
    document.addEventListener("visibilitychange", handleVisibleOrFocus);
    return () => {
      unsubscribeInvalidated();
      window.removeEventListener("focus", handleVisibleOrFocus);
      document.removeEventListener("visibilitychange", handleVisibleOrFocus);
    };
  }, [
    options.enabled,
    options.workspaceIdentity,
    options.workspacePath,
    rpcReady,
    services.broadcastService,
  ]);

  // 用 scope 身份隔离不同会话/工作区/远端连接；同一 scope 内的热刷新复用 requestScope，保持已有列表不闪烁。
  const requestScope = useMemo(
    () => ({}),
    [identityKey, options.enabled, remoteSessionId, rpcReady, services],
  );

  useEffect(() => {
    if (!options.enabled || !options.workspacePath || !rpcReady) return;
    const seq = ++requestSeqRef.current;
    let cancelled = false;
    setScopedState((current) =>
      current.scope === requestScope && current.value.authority !== null
        ? current
        : {
            scope: requestScope,
            value: { skills: [], authority: null, loading: true, error: null },
          },
    );
    const params = {
      workspacePath: options.workspacePath,
      ...(options.workspaceIdentity ? { workspaceIdentity: options.workspaceIdentity } : {}),
      ...(remoteSessionId ? { remoteSessionId } : {}),
      ...(options.sessionId ? { sessionId: options.sessionId } : {}),
    };
    services.lcodeAgentService
      .getSkillReferenceCatalog(params)
      .then((result) => {
        if (cancelled || seq !== requestSeqRef.current) return;
        setScopedState({
          scope: requestScope,
          value: {
            skills: result.skills,
            authority: result.authority,
            loading: false,
            error: null,
          },
        });
      })
      .catch((error: unknown) => {
        if (cancelled || seq !== requestSeqRef.current) return;
        const message = error instanceof Error ? error.message : String(error);
        logger.warn("[useSkills] 拉取对话 Skill catalog 失败", {
          error: message,
          requestKey,
        });
        setScopedState({
          scope: requestScope,
          value: { skills: [], authority: null, loading: false, error: message },
        });
      });
    return () => {
      cancelled = true;
    };
  }, [
    options.enabled,
    options.sessionId,
    options.workspaceIdentity,
    options.workspacePath,
    remoteSessionId,
    requestKey,
    requestScope,
    rpcReady,
    services,
  ]);

  if (
    !options.enabled ||
    !options.workspacePath ||
    !rpcReady ||
    scopedState.scope !== requestScope
  ) {
    return EMPTY_STATE;
  }
  return scopedState.value;
}
