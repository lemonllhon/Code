import type { IDisposable } from "@lcode/rpc";
import type { ILCodeAgentService } from "@lcode/services";
import type { HostToAssistantMessage } from "@lcode/shared/desktop-assistant";
import type { PendingInteraction } from "@lcode/shared/lcode-protocol-v4";

export interface ProjectedSessionProgressUpdate {
  workspaceKey: string;
  sessionId: string;
  phase: Extract<HostToAssistantMessage, { type: "host.progress" }>["phase"];
  stepSummary?: string;
  activeForegroundExecutionId?: string;
  pendingApproval?: {
    interactionId: string;
    summary: string;
    scopeDisplayName: string;
    allowOnceOptionId?: string;
    denyOptionId?: string;
  };
}

function summarizePendingApproval(
  interactions: readonly PendingInteraction[] | undefined,
): ProjectedSessionProgressUpdate["pendingApproval"] {
  const first = interactions?.[0];
  if (!first) return undefined;
  if (first.payload.kind === "permission") {
    const allowOnceOption = first.payload.options.find((opt) => opt.kind === "allowOnce");
    const denyOption = first.payload.options.find((opt) => opt.kind === "deny");
    return {
      interactionId: first.interactionId,
      summary: first.payload.summary.trim().slice(0, 512) || "Action requires approval",
      scopeDisplayName: first.payload.toolName.trim().slice(0, 128) || "Permission",
      ...(allowOnceOption?.optionId ? { allowOnceOptionId: allowOnceOption.optionId } : {}),
      ...(denyOption?.optionId ? { denyOptionId: denyOption.optionId } : {}),
    };
  }
  if (first.payload.kind === "userInput") {
    return {
      interactionId: first.interactionId,
      summary: first.payload.prompt.trim().slice(0, 512) || "Input required",
      scopeDisplayName: first.payload.toolName?.trim().slice(0, 128) || "Session input",
    };
  }
  return {
    interactionId: first.interactionId,
    summary: "Workspace hook review required",
    scopeDisplayName: "Workspace hooks",
  };
}

function mapControlPhase(
  rawPhase: unknown,
  hasPendingApproval: boolean,
): ProjectedSessionProgressUpdate["phase"] {
  if (hasPendingApproval) return "waitingApproval";
  if (rawPhase === "running" || rawPhase === "streaming" || rawPhase === "busy") return "running";
  if (rawPhase === "error" || rawPhase === "failed") return "error";
  if (rawPhase === "completed") return "completed";
  return "idle";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 订阅原窗口 Local Host 的 `desktop-continuous` V4 会话帧，将运行态与 `pendingInteractions`
 * 投影为桌面助手可消费的只读 `host.progress` 事实（绝不写入或绕过原审批链）。
 */
export function createDesktopAssistantSessionProjection(params: {
  agentService: ILCodeAgentService;
  ensureReady?: () => Promise<void>;
  onUpdate: (update: ProjectedSessionProgressUpdate) => void;
}) {
  let activeSub: {
    workspacePath: string;
    workspaceIdentity?: string;
    workspaceKey: string;
    sessionId: string;
    subscriptionId?: string;
    frameDisposable: IDisposable;
  } | null = null;
  let lastPhase: ProjectedSessionProgressUpdate["phase"] = "idle";
  let lastExecId: string | undefined;
  let lastPendingApproval: ProjectedSessionProgressUpdate["pendingApproval"];
  let lastSignature = "";
  let generation = 0;

  function emitIfChanged(workspaceKey: string, sessionId: string, stepSummary?: string): void {
    const signature = JSON.stringify([
      workspaceKey,
      sessionId,
      lastPhase,
      lastExecId ?? null,
      lastPendingApproval ?? null,
      stepSummary ?? null,
    ]);
    if (signature === lastSignature) return;
    lastSignature = signature;
    params.onUpdate({
      workspaceKey,
      sessionId,
      phase: lastPhase,
      ...(stepSummary ? { stepSummary } : {}),
      ...(lastExecId ? { activeForegroundExecutionId: lastExecId } : {}),
      ...(lastPendingApproval ? { pendingApproval: lastPendingApproval } : {}),
    });
  }

  function applySnapshotOrPatch(
    workspaceKey: string,
    sessionId: string,
    source: {
      control?: unknown;
      pendingInteractions?: readonly PendingInteraction[];
    },
  ): void {
    if (source.pendingInteractions !== undefined) {
      lastPendingApproval = summarizePendingApproval(source.pendingInteractions);
    }
    let rawPhase: unknown = lastPhase === "waitingApproval" ? "running" : lastPhase;
    if (isRecord(source.control)) {
      if (source.control.phase !== undefined) rawPhase = source.control.phase;
      if (typeof source.control.activeForegroundExecutionId === "string") {
        lastExecId = source.control.activeForegroundExecutionId || undefined;
      } else if (source.control.activeForegroundExecutionId === null) {
        lastExecId = undefined;
      }
    }
    lastPhase = mapControlPhase(rawPhase, Boolean(lastPendingApproval));
    const stepSummary = lastPendingApproval
      ? lastPendingApproval.summary
      : lastPhase === "running"
        ? "Running in LCode"
        : undefined;
    emitIfChanged(workspaceKey, sessionId, stepSummary);
  }

  function stop(): void {
    generation += 1;
    const prev = activeSub;
    activeSub = null;
    lastPhase = "idle";
    lastExecId = undefined;
    lastPendingApproval = undefined;
    lastSignature = "";
    if (!prev) return;
    prev.frameDisposable.dispose();
    if (
      prev.subscriptionId &&
      typeof params.agentService.unsubscribeConversationV4 === "function"
    ) {
      void params.agentService
        .unsubscribeConversationV4({
          workspacePath: prev.workspacePath,
          ...(prev.workspaceIdentity ? { workspaceIdentity: prev.workspaceIdentity } : {}),
          subscriptionId: prev.subscriptionId,
        })
        .catch(() => undefined);
    }
  }

  async function watch(target: {
    workspacePath: string;
    workspaceIdentity?: string;
    sessionId: string;
  }): Promise<void> {
    const workspaceKey = target.workspaceIdentity?.trim() || target.workspacePath;
    const sessionId = target.sessionId.trim();
    if (activeSub && activeSub.workspaceKey === workspaceKey && activeSub.sessionId === sessionId) {
      return;
    }
    stop();
    // 草稿占位会话尚未在后端持久化，此时订阅 V4 会稳定触发 V4SubscribeSessionUnavailableError；
    // 待首次发送由桥接自动创建真实 sessionId 后再订阅，避免启动期刷屏误报。
    if (!sessionId || sessionId === "draft-local-session") {
      return;
    }
    if (
      typeof params.agentService.subscribeConversationV4 !== "function" ||
      typeof params.agentService.onDynamicConversationFrame !== "function"
    ) {
      return;
    }
    const myGen = ++generation;
    const frameDisposable = params.agentService.onDynamicConversationFrame({
      workspacePath: target.workspacePath,
      ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
    })((candidate) => {
      if (generation !== myGen || !isRecord(candidate)) return;
      const frame = isRecord(candidate.frame) ? candidate.frame : candidate;
      if (frame.sessionId && frame.sessionId !== sessionId) return;
      if (frame.kind === "snapshot" && isRecord(frame.snapshot)) {
        applySnapshotOrPatch(workspaceKey, sessionId, {
          control: frame.snapshot.control,
          pendingInteractions: Array.isArray(frame.snapshot.pendingInteractions)
            ? (frame.snapshot.pendingInteractions as PendingInteraction[])
            : undefined,
        });
        return;
      }
      if (frame.kind === "delta" && Array.isArray(frame.deltas)) {
        for (const delta of frame.deltas) {
          if (isRecord(delta) && delta.op === "state.updated" && isRecord(delta.patch)) {
            applySnapshotOrPatch(workspaceKey, sessionId, {
              control: delta.patch.control,
              pendingInteractions: Array.isArray(delta.patch.pendingInteractions)
                ? (delta.patch.pendingInteractions as PendingInteraction[])
                : undefined,
            });
          }
        }
      }
    });

    activeSub = {
      workspacePath: target.workspacePath,
      workspaceIdentity: target.workspaceIdentity,
      workspaceKey,
      sessionId,
      frameDisposable,
    };

    try {
      if (params.ensureReady) {
        await params.ensureReady();
      }
      if (generation !== myGen) return;
      const result = await params.agentService.subscribeConversationV4({
        workspacePath: target.workspacePath,
        ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
        sessionId,
      });
      if (generation !== myGen) {
        if (
          result?.ack?.subscriptionId &&
          typeof params.agentService.unsubscribeConversationV4 === "function"
        ) {
          void params.agentService
            .unsubscribeConversationV4({
              workspacePath: target.workspacePath,
              ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
              subscriptionId: result.ack.subscriptionId,
            })
            .catch(() => undefined);
        }
        return;
      }
      if (activeSub && result?.ack?.subscriptionId) {
        activeSub.subscriptionId = result.ack.subscriptionId;
      }
    } catch (_subscribeFailed) {
      // 失败后若保留 activeSub，下次真实会话重绑会被误判为已订阅。旧请求不得清理新会话。
      if (generation === myGen) stop();
      void _subscribeFailed;
    }
  }

  return {
    watch,
    stop,
    getPendingApproval: () => lastPendingApproval,
    isRunning: () => lastPhase === "running" || lastPhase === "waitingApproval",
  };
}
