import {
  textFromLCodeMessageParts,
  type LCodeMessageWithParts,
  type LCodeSessionStateSnapshot,
} from "@lcode/shared";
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

const FLOOR_YIELD_MS = 15_000;
const TURN_TIMEOUT_MS = 10 * 60_000;
const POLL_INTERVAL_MS = 350;
const READ_ONLY_DISALLOWED_TOOLS = ["Edit", "Write", "NotebookEdit"] as const;

function resolveWorkspaceTarget(room: MemberTurnRunRequest["room"]) {
  if (room.project) {
    return {
      workspacePath: room.project.workspacePath,
      ...(room.project.workspaceIdentity
        ? { workspaceIdentity: room.project.workspaceIdentity }
        : {}),
    };
  }
  return { workspacePath: getConversationWorkspaceDir() };
}

function collectAssistantOutput(
  messages: readonly LCodeMessageWithParts[],
  previousMessageCount: number,
  startedAt: number,
  yielded: boolean,
): {
  text: string;
  toolSummary?: MemberTurnRunResult["toolSummary"];
  errorCode?: string;
  errorMessage?: string;
} {
  const slice = messages.slice(Math.max(0, previousMessageCount));
  const textParts: string[] = [];
  let toolCount = 0;
  let editedFiles = 0;
  const details: string[] = [];
  let errorCode: string | undefined;
  let errorMessage: string | undefined;

  for (const msg of slice) {
    if (msg.info.role !== "assistant") continue;
    const text = textFromLCodeMessageParts(msg.parts).trim();
    if (text) textParts.push(text);
    for (const part of msg.parts) {
      if (part.type !== "tool") continue;
      toolCount += 1;
      if (
        part.tool === "Edit" ||
        part.tool === "Write" ||
        part.tool === "ApplyPatch" ||
        part.tool === "NotebookEdit"
      ) {
        editedFiles += 1;
      }
      if (details.length < 12) {
        details.push(`${part.tool} (${part.state.status})`);
      }
    }
    if (msg.info.error && typeof msg.info.error === "object") {
      const errObj = msg.info.error as Record<string, unknown>;
      const dataObj =
        errObj.data && typeof errObj.data === "object"
          ? (errObj.data as Record<string, unknown>)
          : undefined;
      if (typeof dataObj?.code === "string") errorCode = dataObj.code;
      else if (typeof errObj.name === "string") errorCode = errObj.name;
      if (typeof dataObj?.message === "string") errorMessage = dataObj.message;
      else if (typeof errObj.message === "string") errorMessage = errObj.message;
    }
  }

  return {
    text: textParts.join("\n").trim(),
    ...(toolCount > 0
      ? {
          toolSummary: {
            toolCount,
            editedFiles,
            elapsedMs: Math.max(0, Date.now() - startedAt),
            details,
            yieldedFloor: yielded,
          },
        }
      : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(errorMessage ? { errorMessage } : {}),
  };
}

function readPendingApprovals(snapshot: LCodeSessionStateSnapshot): string[] {
  return snapshot.runtime.pendingRequestIds ?? [];
}

/**
 * 通过宿主权威 `ILCodeAgentService` 驱动群成员的真实独立会话：
 * 复用本地/远端 Host、`lcode-execd`、隐私脱敏、只读工具禁用与 V4 审批流。
 */
export function createAgentSessionBridge(deps: {
  resolveAgentService: (room: MemberTurnRunRequest["room"]) => ILCodeAgentService | null;
}): TeamMemberExecutionPort {
  return {
    async runMemberTurn(request: MemberTurnRunRequest): Promise<MemberTurnRunResult> {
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
      let sessionId = request.member.boundSessionId;
      let previousMessageCount = 0;

      if (!sessionId) {
        const createEnvelope = createHostCommandEnvelope({
          type: "createSession",
          sessionId: null,
          payload: {
            workspaceId: target.workspaceIdentity ?? target.workspacePath,
            ...(request.room.project?.isolation === "worktree"
              ? {
                  execution: request.room.project.executionBindingId
                    ? {
                        mode: "worktree" as const,
                        existingBinding: {
                          bindingId: request.room.project.executionBindingId,
                        },
                      }
                    : {
                        mode: "worktree" as const,
                        taskName: request.room.name,
                      },
                }
              : {}),
            ...(request.modelSelection
              ? { config: { modelSelection: request.modelSelection } }
              : {}),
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
        if (!createdSessionId) {
          return {
            text: "",
            errorCode: "session_create_failed",
            errorMessage: "Failed to create member session.",
          };
        }
        sessionId = createdSessionId;
      } else {
        try {
          const prior = await agent.readSession({ ...target, sessionId });
          previousMessageCount = prior.messages.length;
        } catch (_priorSessionMissing) {
          // 历史绑定会话已被清理或处于新工作区时退回 0 计数继续发送。
          previousMessageCount = 0;
        }
      }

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
          ...(v4Attachments.length > 0 ? { attachments: v4Attachments } : {}),
          ...(request.modelSelection ? { modelSelection: request.modelSelection } : {}),
          ...(request.member.readOnly ? { toolDisallowlist: [...READ_ONLY_DISALLOWED_TOOLS] } : {}),
        },
      });
      assertV4CommandAckOk(
        "sendText",
        await agent.sendConversationCommandV4({ ...target, envelope: sendEnvelope }),
        "send team member turn",
      );

      const seenApprovals = new Set<string>();
      let yielded = false;
      let observedRunning = false;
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
          for (const interactionId of readPendingApprovals(snapshot)) {
            if (seenApprovals.has(interactionId)) continue;
            seenApprovals.add(interactionId);
            request.onApprovalRequired?.({
              childSessionId: sessionId,
              interactionId,
              title: `${request.member.displayName} 需要执行审批`,
              detail: `会话 ${sessionId} 等待权限或输入确认（${interactionId}）`,
              riskLevel: "high",
            });
          }
          if (snapshot.runtime.activeTurnId) {
            observedRunning = true;
          }
          const settled =
            !snapshot.runtime.activeTurnId &&
            (observedRunning || snapshot.messages.length > previousMessageCount);
          if (settled) {
            const output = collectAssistantOutput(
              snapshot.messages,
              previousMessageCount,
              startedAt,
              yielded,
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
      if (!agent) return;
      const target = resolveWorkspaceTarget(request.room);
      const envelope = createHostCommandEnvelope({
        type: "stop",
        sessionId: request.sessionId,
        payload: {},
      });
      await agent.sendConversationCommandV4({ ...target, envelope });
    },

    async resolveMemberApproval(request): Promise<void> {
      const agent = deps.resolveAgentService(request.room);
      if (!agent) return;
      const target = resolveWorkspaceTarget(request.room);
      const envelope = createHostCommandEnvelope({
        type: "resolveInteraction",
        sessionId: request.sessionId,
        payload: {
          interactionId: request.interactionId,
          answer: {
            action: request.decision === "approve" ? "accept" : "decline",
            ...(request.note ? { freeText: request.note } : {}),
          },
        },
      });
      await agent.sendConversationCommandV4({ ...target, envelope });
    },
  };
}
