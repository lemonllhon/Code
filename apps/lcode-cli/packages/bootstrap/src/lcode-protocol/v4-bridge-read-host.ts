import type { V4GatewayHost } from "../lcode-protocol-v4/v4-gateway.js";

import { readBackgroundBashOutputFromOwner } from "./background-work-owner.js";

import { type V4ConversationFileRewindPreviewResult } from "@lcode/shared/lcode-protocol-v4";

import { V4CapabilityUnsupportedError } from "../lcode-protocol-v4/commands/handlers/interaction-background.js";

import { readConversationFileChangesFromEvents } from "../lcode-protocol-v4/cold-file-change-summaries.js";

import {
  SESSION_ENTRY_WORKSPACE_CHECKPOINT,
  SESSION_ENTRY_WORKSPACE_GIT_TURN_DIFF,
  type MessageId,
  type SessionId,
  type TurnId,
} from "@lcode/contracts";

import type {
  LCodeProtocolAgentServerContext,
  LCodeProtocolSessionRecord,
} from "./server-types.js";

import { resolveConversationReadWorkspace } from "./conversation-read-workspace.js";
import { createPersistedWorkflowReadFacade } from "./persisted-workflow-read-facade.js";
import { resolveConversationReader } from "./conversation-reader.js";

async function previewConversationFileRewind(
  record: LCodeProtocolSessionRecord,
  messageIds: readonly string[],
  targetTurnId?: TurnId | null,
): Promise<V4ConversationFileRewindPreviewResult> {
  return record.app.runtime.previewWorkspaceFileRewind({
    targetMessageIds: messageIds as MessageId[],
    ...(targetTurnId ? { targetTurnId } : {}),
  });
}

export function createV4ReadHost(
  context: LCodeProtocolAgentServerContext,
): Pick<
  V4GatewayHost,
  | "putSessionAttachment"
  | "putDraftAttachment"
  | "beginAttachmentStage"
  | "readBackgroundBashOutput"
  | "readSessionAttachment"
  | "readSessionAttachmentRange"
  | "statSessionAttachment"
  | "resolveSessionAttachmentPreviewSource"
  | "getConversationFileChanges"
  | "listDynamicWorkflowRunEvents"
  | "listDynamicWorkflowRuns"
  | "listDynamicWorkflowRunArtifacts"
  | "listDynamicWorkflowRunArtifactItems"
  | "readDynamicWorkflowRunArtifact"
  | "listDynamicWorkflowRunWorkspaceNodes"
  | "readDynamicWorkflowRunNodeResult"
  | "previewConversationFileRewind"
> {
  async function workflowReadFacade(sessionId: string) {
    const record = context.sessions.get(sessionId);
    if (record) return record.app;
    const stored = await context.deps.sessionStore?.getSession(sessionId as SessionId);
    await resolveConversationReadWorkspace(context, sessionId, stored);
    return createPersistedWorkflowReadFacade(context, sessionId);
  }
  return {
    putDraftAttachment: context.deps.putDraftAttachment,
    beginAttachmentStage: async (target, mime) => {
      if (target.draftId)
        return (await context.deps.beginDraftAttachmentStage?.(target.draftId, mime)) ?? null;
      const record = target.sessionId && context.sessions.get(target.sessionId);
      if (!record) throw new Error("fault.attachment.sessionNotFound");
      return (await record.app.beginPromptAttachmentStage?.(mime)) ?? null;
    },
    // gateway 已完成逐片总量/checksum 校验，只把完整 bytes 原子写 artifact。
    putSessionAttachment: async (sessionId, input) => {
      const record = context.sessions.get(sessionId);
      if (!record) {
        throw new Error(`fault.attachment.sessionNotFound: ${sessionId}`);
      }
      return record.app.writePromptAttachment(input);
    },

    readBackgroundBashOutput: (sessionId, workId) =>
      readBackgroundBashOutputFromOwner(context, sessionId, workId),

    readSessionAttachment: async (sessionId, input) => {
      const direct = context.sessions.get(sessionId);
      if (direct) return direct.app.readPromptAttachment(input);
      const reader = await resolveConversationReader(context, sessionId);
      if (!reader.attachments) throw new Error("fault.attachment.readUnsupported");
      return reader.attachments.readPromptAttachment(input);
    },
    readSessionAttachmentRange: async (sessionId, input) => {
      const direct = context.sessions.get(sessionId);
      const facade =
        direct?.app ?? (await resolveConversationReader(context, sessionId)).attachments;
      return (await facade?.readPromptAttachmentRange?.(input)) ?? null;
    },

    statSessionAttachment: async (sessionId, input) => {
      const direct = context.sessions.get(sessionId);
      const facade =
        direct?.app ?? (await resolveConversationReader(context, sessionId)).attachments;
      if (!facade?.statPromptAttachment) {
        throw new Error("fault.attachment.statUnsupported");
      }
      return facade.statPromptAttachment(input);
    },

    resolveSessionAttachmentPreviewSource: async (sessionId, input) => {
      const direct = context.sessions.get(sessionId);
      const facade =
        direct?.app ?? (await resolveConversationReader(context, sessionId)).attachments;
      if (!facade) throw new Error("fault.attachment.previewUnsupported");
      return facade.resolvePromptAttachmentPreviewSource(input);
    },

    getConversationFileChanges: async (sessionId, _targetRowId, messageIds, targetTurnId) => {
      const reader = await resolveConversationReader(context, sessionId);
      // 根因：单轮 fileChanges 只消费 CheckpointCreated 与内存 ModelComplete，过去按无 type
      // 条件加载该会话全部 session_entry，在长会话上触发大量无关行的反序列化。
      const [checkpointEntries, gitTurnDiffEntries] = await Promise.all([
        context.deps.sessionStore?.sessionEntries?.({
          sessionID: sessionId as SessionId,
          type: SESSION_ENTRY_WORKSPACE_CHECKPOINT,
        }) ?? Promise.resolve([]),
        context.deps.sessionStore?.sessionEntries?.({
          sessionID: sessionId as SessionId,
          type: SESSION_ENTRY_WORKSPACE_GIT_TURN_DIFF,
        }) ?? Promise.resolve([]),
      ]);
      const entries = [...checkpointEntries, ...gitTurnDiffEntries];
      const events = reader.workspaceEventsFromEntries(entries, reader.memoryEvents);
      return readConversationFileChangesFromEvents({
        events,
        messageIds,
        readArtifact: reader.readArtifact,
        ...(targetTurnId ? { targetTurnId } : {}),
      });
    },

    listDynamicWorkflowRunEvents: async (sessionId, input) => {
      const reader = await workflowReadFacade(sessionId);
      if (!reader.listDynamicWorkflowRunEvents) {
        throw new V4CapabilityUnsupportedError("listDynamicWorkflowRunEvents", sessionId);
      }
      return reader.listDynamicWorkflowRunEvents(input);
    },

    listDynamicWorkflowRuns: async (sessionId, input) => {
      const reader = await workflowReadFacade(sessionId);
      if (!reader.listDynamicWorkflowRuns) {
        throw new V4CapabilityUnsupportedError("listDynamicWorkflowRuns", sessionId);
      }
      return reader.listDynamicWorkflowRuns(input);
    },

    listDynamicWorkflowRunArtifacts: async (sessionId, input) => {
      const reader = await workflowReadFacade(sessionId);
      if (!reader.listDynamicWorkflowRunArtifacts) {
        throw new V4CapabilityUnsupportedError("listDynamicWorkflowRunArtifacts", sessionId);
      }
      return reader.listDynamicWorkflowRunArtifacts(input);
    },

    listDynamicWorkflowRunArtifactItems: async (sessionId, input) => {
      const reader = await workflowReadFacade(sessionId);
      if (!reader.listDynamicWorkflowRunArtifactItems) {
        throw new V4CapabilityUnsupportedError("listDynamicWorkflowRunArtifactItems", sessionId);
      }
      return reader.listDynamicWorkflowRunArtifactItems(input);
    },

    readDynamicWorkflowRunArtifact: async (sessionId, input) => {
      const reader = await workflowReadFacade(sessionId);
      if (!reader.readDynamicWorkflowRunArtifact) {
        throw new V4CapabilityUnsupportedError("readDynamicWorkflowRunArtifact", sessionId);
      }
      return reader.readDynamicWorkflowRunArtifact(input);
    },

    listDynamicWorkflowRunWorkspaceNodes: async (sessionId, input) => {
      const reader = await workflowReadFacade(sessionId);
      if (!reader.listDynamicWorkflowRunWorkspaceNodes) {
        throw new V4CapabilityUnsupportedError("listDynamicWorkflowRunWorkspaceNodes", sessionId);
      }
      return reader.listDynamicWorkflowRunWorkspaceNodes(input);
    },

    readDynamicWorkflowRunNodeResult: async (sessionId, input) => {
      const reader = await workflowReadFacade(sessionId);
      if (!reader.readDynamicWorkflowRunNodeResult) {
        throw new V4CapabilityUnsupportedError("readDynamicWorkflowRunNodeResult", sessionId);
      }
      return reader.readDynamicWorkflowRunNodeResult(input);
    },

    previewConversationFileRewind: async (sessionId, _targetRowId, messageIds, targetTurnId) => {
      const record = context.sessions.get(sessionId);
      if (record) return previewConversationFileRewind(record, messageIds, targetTurnId);
      return (await resolveConversationReader(context, sessionId)).previewFileRewind(
        messageIds,
        targetTurnId,
      );
    },
  };
}
