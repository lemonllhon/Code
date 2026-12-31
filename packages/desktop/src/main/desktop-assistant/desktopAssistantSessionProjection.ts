import type { IDisposable } from "@lcode/rpc";
import type { ILCodeAgentService } from "@lcode/services";
import type { HostToAssistantMessage } from "@lcode/shared/desktop-assistant";
import {
  conversationTopic,
  conversationTopicFrameSchema,
  PROTOCOL_V4_LIMITS,
  TopicWireFrameAssembler,
  type ConversationTopicFrame,
  type ConversationTopicWireCandidate,
  type PendingInteraction,
  type SessionControl,
  type StatePatch,
} from "@lcode/shared/lcode-protocol-v4";
import {
  createProgressDetails,
  progressPreview,
  type ProgressDetails,
} from "./desktopAssistantProgressDetails.js";

interface SessionTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string;
}

export interface ProjectedSessionProgressUpdate extends ProgressDetails {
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
    const preview = progressPreview(first.payload.summary);
    const allowOnceOption = preview
      ? first.payload.options.find((opt) => opt.kind === "allowOnce")
      : undefined;
    const denyOption = first.payload.options.find((opt) => opt.kind === "deny");
    return {
      interactionId: first.interactionId,
      summary: preview ?? "Review action in LCode",
      scopeDisplayName: progressPreview(first.payload.toolName.slice(0, 128)) ?? "Permission",
      ...(allowOnceOption?.optionId ? { allowOnceOptionId: allowOnceOption.optionId } : {}),
      ...(denyOption?.optionId ? { denyOptionId: denyOption.optionId } : {}),
    };
  }
  if (first.payload.kind === "userInput") {
    return {
      interactionId: first.interactionId,
      summary:
        (!first.payload.sensitive && progressPreview(first.payload.prompt)) || "Input required",
      scopeDisplayName:
        progressPreview(first.payload.toolName?.slice(0, 128) ?? "") ?? "Session input",
    };
  }
  return {
    interactionId: first.interactionId,
    summary: "Workspace hook review required",
    scopeDisplayName: "Workspace hooks",
  };
}

function mapControlPhase(
  rawPhase: SessionControl["phase"],
  hasPendingApproval: boolean,
): ProjectedSessionProgressUpdate["phase"] {
  if (hasPendingApproval) return "waitingApproval";
  if (rawPhase === "running" || rawPhase === "prewarming") return "running";
  if (rawPhase === "error") return "error";
  if (rawPhase === "completedSuccess" || rawPhase === "completedInterrupted") return "completed";
  return "idle";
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
  let activeSub:
    | (SessionTarget & {
        workspaceKey: string;
        subscriptionId?: string;
        frameDisposable: IDisposable;
      })
    | null = null;
  let controlPhase: SessionControl["phase"] = "draft";
  let lastExecId: string | undefined;
  let lastPendingApproval: ProjectedSessionProgressUpdate["pendingApproval"];
  let lastSignature = "";
  let generation = 0;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  const details = createProgressDetails();
  const assembler = new TopicWireFrameAssembler(conversationTopicFrameSchema);

  function emitIfChanged(): void {
    clearTimeout(flushTimer);
    flushTimer = undefined;
    if (!activeSub) return;
    const phase = mapControlPhase(controlPhase, Boolean(lastPendingApproval));
    const update: ProjectedSessionProgressUpdate = {
      workspaceKey: activeSub.workspaceKey,
      sessionId: activeSub.sessionId,
      phase,
      ...details.read(),
      stepSummary:
        lastPendingApproval?.summary ?? (phase === "running" ? "Running in LCode" : undefined),
      ...(lastExecId ? { activeForegroundExecutionId: lastExecId } : {}),
      ...(lastPendingApproval ? { pendingApproval: lastPendingApproval } : {}),
    };
    const signature = JSON.stringify(update);
    if (signature === lastSignature) return;
    lastSignature = signature;
    params.onUpdate(update);
  }

  function applyState(source: StatePatch): void {
    if (source.pendingInteractions !== undefined) {
      lastPendingApproval = summarizePendingApproval(source.pendingInteractions);
    }
    if (source.control) {
      const { phase, activeWorks } = source.control;
      if (
        mapControlPhase(controlPhase, false) !== "running" &&
        mapControlPhase(phase, false) === "running"
      )
        details.reset();
      controlPhase = phase;
      // V4 按工作项报告前台执行 ID；旧的顶层字段不在真实帧中。
      lastExecId =
        activeWorks.find((work) => work.kind === "primaryTurn")?.foregroundExecutionId ??
        (activeWorks.length === 1 ? activeWorks[0]?.foregroundExecutionId : undefined);
    }
  }

  function project(payload: ConversationTopicFrame["payload"]) {
    if (payload.kind === "snapshot") {
      applyState(payload.snapshot);
      details.snapshot(payload.snapshot);
    } else {
      for (const delta of payload.deltas) {
        if (delta.op === "state.updated") applyState(delta.patch);
      }
      details.apply(payload.deltas);
      // 同一批增量原子投影。只合并高频文本尾帧，不推迟审批、停止或状态变化。
      if (payload.deltas.every((delta) => delta.op === "row.delta")) {
        if (!flushTimer) {
          flushTimer = setTimeout(emitIfChanged, 80);
          flushTimer.unref?.();
        }
        return;
      }
    }
    emitIfChanged();
  }

  function stop(): void {
    generation += 1;
    const prev = activeSub;
    activeSub = null;
    clearTimeout(flushTimer);
    flushTimer = undefined;
    assembler.clear();
    details.reset();
    controlPhase = "draft";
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

  function matchesTarget(target: SessionTarget): boolean {
    return (
      activeSub?.workspaceKey === (target.workspaceIdentity?.trim() || target.workspacePath) &&
      activeSub.sessionId === target.sessionId.trim()
    );
  }

  async function subscribe(target: SessionTarget, retry: boolean): Promise<void> {
    const workspaceKey = target.workspaceIdentity?.trim() || target.workspacePath;
    const sessionId = target.sessionId.trim();
    if (matchesTarget(target)) {
      // 重新打开同一会话也会分配新绑定代次。复用原订阅并重发一次完整显示态，避免丢失审批。
      if (lastSignature) {
        lastSignature = "";
        emitIfChanged();
      }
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
    const topic = conversationTopic(sessionId);
    const pending: ConversationTopicWireCandidate[] = [];
    let pendingBytes = 0;
    let watermark: number | undefined;

    function recover() {
      if (generation !== myGen) return;
      stop();
      // 断档后不可把后续文本拼到旧行，也不能继续允许已过期的审批。
      params.onUpdate({ workspaceKey, sessionId, phase: "disconnected" });
      if (retry && generation === myGen + 1) void subscribe(target, false);
    }

    function accept(candidate: ConversationTopicWireCandidate) {
      if (generation !== myGen || candidate.subscriptionId !== activeSub?.subscriptionId) return;
      for (const event of assembler.accept(candidate)) {
        if (event.kind === "fault") return recover();
        const { payload, fromSeq, toSeq } = event.frame;
        if (watermark !== undefined && toSeq < watermark) continue;
        if (payload.kind === "snapshot") {
          if (payload.snapshot.sessionId !== sessionId || payload.snapshot.seq !== toSeq)
            return recover();
        } else {
          if (toSeq === watermark) continue;
          if (fromSeq !== watermark) return recover();
        }
        watermark = toSeq;
        project(payload);
      }
    }

    const frameDisposable = params.agentService.onDynamicConversationFrame({
      workspacePath: target.workspacePath,
      ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
    })((candidate) => {
      if (generation !== myGen || candidate.topic !== topic) return;
      // ACK 与初始通知可能在同一 RPC 批次到达；仅在 ACK 确认归属后交给共享解帧器。
      if (activeSub?.subscriptionId) return accept(candidate);
      pendingBytes += Buffer.byteLength(JSON.stringify(candidate));
      if (pendingBytes > PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxStagedBytes) return recover();
      pending.push(candidate);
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
        for (const candidate of pending) accept(candidate);
        pending.length = 0;
      } else {
        stop();
      }
    } catch (_subscribeFailed) {
      // 失败后若保留 activeSub，下次真实会话重绑会被误判为已订阅。旧请求不得清理新会话。
      if (generation === myGen) stop();
      void _subscribeFailed;
    }
  }

  return {
    watch: (target: SessionTarget) => subscribe(target, true),
    stop,
    getPendingApproval: (target?: SessionTarget) =>
      !target || matchesTarget(target) ? lastPendingApproval : undefined,
    isRunning: () =>
      mapControlPhase(controlPhase, false) === "running" || Boolean(lastPendingApproval),
  };
}
