import { resolveWorkspaceKey, type ModelSelection } from "@lcode/shared";
import { getConversationWorkspaceDir } from "#src/foundation/paths.js";
import type { ILCodeAgentService } from "#src/domains/session/agent-host/lcodeAgent.js";
import {
  assertV4CommandAckOk,
  createHostCommandEnvelope,
} from "#src/domains/session/agent-host/lcodeV4HostCommand.js";
import { isRateLimitFailure } from "../domain/protocol.js";
import type {
  MemberTurnRunRequest,
  MemberTurnRunResult,
  TeamMemberExecutionPort,
} from "../app/ports.js";
import {
  collectAssistantOutput,
  describePendingApproval,
  extractLiveTurnProgress,
  hasMemberTurnSettled,
  memberTurnBaseline,
} from "./sessionSnapshotHelpers.js";
import { prepareMemberSnapshot } from "./memberSessionPreparation.js";

const FLOOR_YIELD_MS = 15_000;
const TURN_TIMEOUT_MS = 10 * 60_000;
const POLL_INTERVAL_MS = 350;
const LIVE_PROGRESS_MIN_INTERVAL_MS = 250;
const READ_ONLY_DISALLOWED_TOOLS = ["Edit", "Write", "NotebookEdit"] as const;

function resolveWorkspaceTarget(room: MemberTurnRunRequest["room"]) {
  if (!room.project) return { workspacePath: getConversationWorkspaceDir() };
  const { workspacePath, workspaceIdentity, remoteSessionId } = room.project;
  return {
    workspacePath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    ...(remoteSessionId ? { remoteSessionId } : {}),
  };
}

/**
 * 通过宿主权威 `ILCodeAgentService` 驱动群成员的真实独立会话：
 * 复用本地/远端 Host、`lcode-execd`、隐私脱敏、只读工具禁用与 V4 审批流。
 */
export function createAgentSessionBridge(deps: {
  resolveAgentService: (room: MemberTurnRunRequest["room"]) => ILCodeAgentService | null;
  resolveModelSelection?: (selection: ModelSelection) => Promise<ModelSelection>;
}): TeamMemberExecutionPort {
  // 同群同段并发首次建树时串行共享首个 Worktree binding，避免每个成员各自重复检出新 Worktree。
  const pendingWorktreeByKey = new Map<string, Promise<string | undefined>>();

  return {
    async runMemberTurn(request: MemberTurnRunRequest): Promise<MemberTurnRunResult> {
      let sessionId = request.member.boundSessionId;
      if (request.signal.aborted) return { sessionId, text: "", cancelled: true };
      const agent = deps.resolveAgentService(request.room);
      if (!agent) {
        const isRemote = Boolean(
          request.room.project?.workspaceIdentity || request.room.project?.remoteSessionId,
        );
        return {
          text: "",
          errorCode: isRemote ? "remote_host_disconnected" : "agent_unavailable",
          errorMessage: isRemote
            ? "绑定的远端 SSH/WSL 工作区尚未连接，请先在侧栏重连后再继续群聊。"
            : "Target workspace host agent is unavailable.",
        };
      }
      const target = resolveWorkspaceTarget(request.room);
      const startedAt = Date.now();
      const roomMode = request.room.permissionMode ?? "build";
      const effectiveModelSelection =
        request.modelSelection && deps.resolveModelSelection
          ? await deps.resolveModelSelection(request.modelSelection)
          : request.modelSelection;
      if (request.signal.aborted) return { sessionId, text: "", cancelled: true };
      let baseline = memberTurnBaseline();

      const isWorktreeRoom = request.room.project?.isolation === "worktree";
      const worktreeKey =
        isWorktreeRoom && request.room.project
          ? `${request.room.roomId}:${request.room.partIndex}:${request.room.project.workspaceKey}`
          : undefined;
      let resolvedBindingId = request.room.project?.executionBindingId;
      // 旧群可能只在原成员的会话里保有树 ID。新成员先找回同一棵树，再创建独立会话。
      const resumeId =
        sessionId ??
        (isWorktreeRoom && !resolvedBindingId ? request.worktreeSourceSessionId : undefined);
      if (resumeId) {
        const prepared = await prepareMemberSnapshot(
          agent,
          request,
          { ...target, sessionId: resumeId },
          sessionId ? "resume" : "worktree_source",
        );
        if (!prepared.ok) return prepared.result;
        resolvedBindingId = prepared.bindingId;
        baseline = prepared.baseline;
        if (request.signal.aborted) return { sessionId, text: "", cancelled: true };
      }

      if (!sessionId) {
        let resolvePendingWorktree: ((bindingId: string | undefined) => void) | undefined;
        let isWorktreeCreator = false;
        if (isWorktreeRoom && worktreeKey && !resolvedBindingId) {
          const inflight = pendingWorktreeByKey.get(worktreeKey);
          if (inflight) {
            request.onLiveProgress?.({ phase: "preparing_worktree", elapsedMs: 0 });
            resolvedBindingId = await inflight;
            if (request.signal.aborted) return { text: "", cancelled: true };
            if (!resolvedBindingId) {
              return {
                text: "",
                errorCode: "session_unavailable",
                errorMessage: "同组成员未能确认工作树，消息未发送。请检查项目后重试。",
              };
            }
          } else {
            isWorktreeCreator = true;
            pendingWorktreeByKey.set(
              worktreeKey,
              new Promise<string | undefined>((resolve) => {
                resolvePendingWorktree = resolve;
              }),
            );
          }
        }
        try {
          request.onLiveProgress?.({
            phase: isWorktreeRoom && !resolvedBindingId ? "preparing_worktree" : "initializing",
            elapsedMs: Math.max(0, Date.now() - startedAt),
          });
          const createEnvelope = createHostCommandEnvelope({
            type: "createSession",
            sessionId: null,
            payload: {
              workspaceId: resolveWorkspaceKey(target),
              ...(isWorktreeRoom
                ? {
                    execution: resolvedBindingId
                      ? {
                          mode: "worktree" as const,
                          existingBinding: { bindingId: resolvedBindingId },
                        }
                      : {
                          mode: "worktree" as const,
                          taskName: request.room.name,
                        },
                  }
                : {}),
              config: {
                mode: roomMode,
                ...(roomMode === "plan" ? { planEnabled: true } : {}),
                ...(effectiveModelSelection ? { modelSelection: effectiveModelSelection } : {}),
              },
            },
          });
          const createAck = assertV4CommandAckOk(
            "createSession",
            await agent.sendConversationCommandV4({ ...target, envelope: createEnvelope }),
            "create team member session",
          );
          const createdSessionId =
            createAck.result &&
            typeof createAck.result === "object" &&
            "sessionId" in createAck.result &&
            typeof createAck.result.sessionId === "string"
              ? createAck.result.sessionId
              : undefined;
          if (!createdSessionId || createdSessionId === request.worktreeSourceSessionId) {
            return {
              text: "",
              errorCode: "session_create_failed",
              errorMessage: "Failed to create member session.",
            };
          }
          sessionId = createdSessionId;
          // 会话刚创建就立即回调登记，保证后续 sessions-index 与 task-index 第一时间识别为群聊内部会话。
          request.onSessionBound?.(createdSessionId);
          if (isWorktreeRoom) {
            const prepared = await prepareMemberSnapshot(
              agent,
              request,
              { ...target, sessionId },
              "created",
              resolvedBindingId,
            );
            if (!prepared.ok) return prepared.result;
            resolvedBindingId = prepared.bindingId;
            baseline = prepared.baseline;
          }
        } finally {
          if (isWorktreeCreator && worktreeKey) {
            pendingWorktreeByKey.delete(worktreeKey);
            resolvePendingWorktree?.(resolvedBindingId);
          }
        }
      }

      if (request.signal.aborted) return { sessionId, text: "", cancelled: true };
      const v4Attachments = (request.attachments ?? [])
        .filter((att) => Boolean(att.path?.trim()))
        .map((att) => ({
          ref: att.path!.trim(),
          fileName: att.name,
          mime: att.mimeType ?? (att.isImage ? "image/png" : "application/octet-stream"),
          bytes: att.bytes ?? 0,
        }));
      const sendEnvelope = createHostCommandEnvelope({
        type: "sendText",
        sessionId,
        payload: {
          text: request.prompt,
          requestedDelivery: "startNow",
          mode: roomMode,
          ...(roomMode === "plan" ? { planEnabled: true } : {}),
          ...(v4Attachments.length > 0 ? { attachments: v4Attachments } : {}),
          ...(effectiveModelSelection ? { modelSelection: effectiveModelSelection } : {}),
          ...(request.member.readOnly ? { toolDisallowlist: [...READ_ONLY_DISALLOWED_TOOLS] } : {}),
        },
      });
      const ack = await agent.sendConversationCommandV4({ ...target, envelope: sendEnvelope });
      // 恢复与发送之间仍可能切换 CLI。仅明确拒收才提示恢复，未知结果不自动重发。
      if (ack.status === "rejected" && ack.reasonCode === "proto.sessionNotFound") {
        return {
          sessionId,
          text: "",
          errorCode: "session_not_found",
          errorMessage: "发送时找不到成员的原会话，消息未被接收。请重试恢复原会话。",
        };
      }
      assertV4CommandAckOk("sendText", ack, "send team member turn");
      request.onLiveProgress?.({
        phase: "thinking",
        elapsedMs: Math.max(0, Date.now() - startedAt),
      });

      const seenApprovals = new Set<string>();
      let yielded = false;
      let observedRunning = false;
      let lastLiveSig = "thinking::0";
      let lastLiveEmitAt = Date.now();
      const yieldTimer = setTimeout(() => {
        yielded = true;
        request.onYieldFloor?.();
      }, FLOOR_YIELD_MS);

      try {
        const deadline = Date.now() + TURN_TIMEOUT_MS;
        while (Date.now() < deadline) {
          if (request.signal.aborted) {
            await this.stopMemberSession({ room: request.room, sessionId });
            return { sessionId, text: "", cancelled: true };
          }
          const snapshot = await agent.readSession({ ...target, sessionId });
          for (const interactionId of snapshot.runtime.pendingRequestIds ?? []) {
            if (seenApprovals.has(interactionId)) continue;
            seenApprovals.add(interactionId);
            const described = describePendingApproval(
              snapshot,
              interactionId,
              request.member.displayName,
            );
            request.onApprovalRequired?.({
              childSessionId: sessionId,
              interactionId,
              title: described.title,
              detail: described.detail,
              riskLevel: described.riskLevel,
            });
          }
          if (snapshot.runtime.activeTurnId) {
            observedRunning = true;
          }
          if (hasMemberTurnSettled(snapshot, baseline, observedRunning)) {
            const output = collectAssistantOutput(
              snapshot.messages,
              baseline.messageCount,
              startedAt,
              yielded,
              snapshot.projection.status === "error" ? snapshot.projection.lastError : undefined,
            );
            const rateLimited = isRateLimitFailure(output.errorCode, output.errorMessage);
            return {
              sessionId,
              text: output.text,
              ...(output.toolSummary ? { toolSummary: output.toolSummary } : {}),
              ...(output.errorCode ? { errorCode: output.errorCode } : {}),
              ...(output.errorMessage ? { errorMessage: output.errorMessage } : {}),
              ...(rateLimited ? { rateLimited: true } : {}),
            };
          }
          if (request.onLiveProgress) {
            const progress = extractLiveTurnProgress(snapshot, baseline.messageCount, startedAt);
            const toolsKey = progress.activeTools.join(",");
            const sig = `${progress.phase}:${toolsKey}:${progress.toolCount}:${progress.text.length}`;
            const phaseOrToolsChanged = !lastLiveSig.startsWith(`${progress.phase}:${toolsKey}:`);
            const nowMs = Date.now();
            if (
              sig !== lastLiveSig &&
              (phaseOrToolsChanged || nowMs - lastLiveEmitAt >= LIVE_PROGRESS_MIN_INTERVAL_MS)
            ) {
              lastLiveSig = sig;
              lastLiveEmitAt = nowMs;
              request.onLiveProgress(progress);
            }
          }
          await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
        }
        return {
          sessionId,
          text: "",
          errorCode: "member_turn_timeout",
          errorMessage: "Member turn timed out waiting for completion.",
        };
      } finally {
        clearTimeout(yieldTimer);
      }
    },

    async stopMemberSession(request): Promise<void> {
      const agent = deps.resolveAgentService(request.room);
      if (!agent) {
        if (request.forDeletion) throw new Error("TEAM_DELETE_UNAVAILABLE");
        return;
      }
      const target = resolveWorkspaceTarget(request.room);
      const envelope = createHostCommandEnvelope({
        type: "stop",
        sessionId: request.sessionId,
        payload: {},
      });
      const ack = await agent.sendConversationCommandV4({ ...target, envelope });
      // 回收后的会话没有驻留回合可停。其余拒绝必须保留群聊，不能进入永久删除。
      if (
        request.forDeletion &&
        !(ack.status === "rejected" && ack.reasonCode === "proto.sessionNotFound")
      ) {
        assertV4CommandAckOk("stop", ack, "stop before deleting team session");
      }
    },

    async resolveMemberApproval(request): Promise<void> {
      const agent = deps.resolveAgentService(request.room);
      if (!agent) return;
      const target = resolveWorkspaceTarget(request.room);
      const approved = request.decision === "approve" || request.decision === "approve_always";
      const optionId =
        request.decision === "approve_always"
          ? "allowAlways"
          : request.decision === "approve"
            ? "allowOnce"
            : "deny";
      const envelope = createHostCommandEnvelope({
        type: "resolveInteraction",
        sessionId: request.sessionId,
        payload: {
          interactionId: request.interactionId,
          answer: {
            // CLI 权限裁决严格按 optionId（allowOnce / allowAlways / deny）放行，
            // 缺省 optionId 会兜底拒绝；同时保留 action 兼容 elicitation / plan 确认。
            optionId,
            action: approved ? "accept" : "decline",
            ...(request.note ? { freeText: request.note } : {}),
          },
        },
      });
      assertV4CommandAckOk(
        "resolveInteraction",
        await agent.sendConversationCommandV4({ ...target, envelope }),
        "resolve team member approval",
      );
    },
  };
}
