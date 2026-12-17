// v4 网关 binder。
// 定位：ConversationV4Gateway 是域无关的通道运行时，本文件把它绑到协议服务器上下文：
// - 帧出口 = context.notify（stdio NDJSON notification，与旧 session/event 同一条管道并存）；
// - 命令执行 = V4CommandExecutor（lcode-protocol-v4/commands/，原生直驱 core）；
//   20 命令全部原生，supports() 未命中（未知命令）→ notImplemented。
// - 过渡钩子（ensureModelReady / afterLegacyStateMutation / closeSession /
//   createSessionRecord / child record registration / resumePersistedSession）在此注入旧协议实现，随旧协议一同删除。
//
// 不做桥接：依赖方向只允许 旧目录 → v4 目录。
// 本文件在旧目录，import v4 executor 合法；v4 目录禁止反向 import 本目录任何模块。
import { executionSetRecoveryFaultSchema, type LCodeWorkspaceRef } from "@lcode/shared";

import { createExternalTurnFaultError } from "@lcode/core";
import { WorkflowExecutionOwnerError } from "@lcode/adapters/storage";

import { V4_NOTIFICATIONS } from "@lcode/shared/lcode-protocol-v4";

import { V4CommandExecutor } from "../lcode-protocol-v4/commands/executor.js";

import { lookupGlobalCreateSessionCommand } from "../lcode-protocol-v4/create-session-command-fact.js";

import type { V4CommandCoreHost } from "../lcode-protocol-v4/commands/types.js";

import { PersistentCommandIndex } from "../lcode-protocol-v4/persistent-command-index.js";

import {
  loadPersistentCommandFacts,
  savePersistentCommandFact,
} from "../lcode-protocol-v4/persistent-command-facts.js";

import {
  ConversationV4Gateway,
  V4CommandNotImplementedError,
} from "../lcode-protocol-v4/v4-gateway.js";

import type { SessionId } from "@lcode/contracts";

import { activateSessionForResume } from "./server-operations.js";

import type { LCodeProtocolAgentServerContext } from "./server-types.js";

import { createProtocolLogger, ProtocolRequestError } from "./server-types.js";

import { createV4QueueAutoDrain } from "./v4-bridge-queue-drain.js";

import { createV4QueryHost } from "./v4-bridge-query-host.js";

import { createV4AdmissionHost } from "./v4-bridge-admission-host.js";

import { createV4SessionHost } from "./v4-bridge-session-host.js";

import { createV4ForkHost } from "./v4-bridge-fork-host.js";

import { createV4SessionIndexHost } from "./v4-bridge-session-index.js";

import { isConversationInputAdmissionCommand } from "./v4-bridge-admission-input.js";

import { createV4ReadHost } from "./v4-bridge-read-host.js";

import { createV4HydrationHost } from "./v4-bridge-hydration.js";
import { observeColdSessionForRead } from "./v4-bridge-cold-read.js";
import {
  isReadOnlyChildTaskType,
  isChildExecutionCommand,
  readChildInputFault,
} from "./child-session-policy.js";
import { applyHistoricalConversationFileRewind } from "./conversation-file-rewind.js";
import { resolveConversationReadWorkspace } from "./conversation-read-workspace.js";

export function createConversationV4Gateway(
  context: LCodeProtocolAgentServerContext,
): ConversationV4Gateway {
  const log = createProtocolLogger(context.deps)?.child({
    module: "bootstrap.lcode_protocol_v4_gateway",
  });
  const persistentCommands = new PersistentCommandIndex({
    loadSession: async (sessionId) => {
      const live = context.sessions.get(sessionId);
      const stored = await context.deps.sessionStore?.getSession(sessionId as SessionId);
      if (!live && !stored) return null;
      const workspacePath = live?.workspace.workspacePath ?? stored?.directory;
      if (!workspacePath) return null;
      const workspaceIdentity = live?.workspace.workspaceIdentity ?? stored?.workspaceID;
      const facts = context.deps.sessionStore
        ? await loadPersistentCommandFacts(context.deps.sessionStore, sessionId as SessionId, {
            discardAdmittedOnLoad: !live,
          })
        : undefined;
      return {
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity: String(workspaceIdentity) } : {}),
        ...(facts ? { facts } : {}),
      };
    },
  });
  let nativeExecutor: V4CommandExecutor;
  const autoDrainV4QueueIfReady = createV4QueueAutoDrain(context, (...args) =>
    nativeExecutor.execute(...args),
  );
  const coreHost: V4CommandCoreHost = {
    applyHistoricalFileRewind: (sessionId, input) =>
      applyHistoricalConversationFileRewind(context, sessionId, input),
    // 同一注册表对象引用：view 是旧 record 的结构化窄视图，字段变更双向可见。
    getRecord: (sessionId) => context.sessions.get(sessionId),
    reloadWorkspaceHookTrustForWorkspace: async (workspaceIdentity, excludeSessionId) => {
      await Promise.all(
        [...context.sessions.entries()]
          .filter(
            ([id, record]) =>
              id !== excludeSessionId &&
              (record.workspace.workspaceKey === workspaceIdentity ||
                record.workspace.workspaceIdentity === workspaceIdentity ||
                record.workspace.workspacePath === workspaceIdentity),
          )
          .map(([, record]) => record.app.reloadWorkspaceHookTrust()),
      );
    },
    // 同一登记表实例：broker（旧目录）注册反向请求 deferred，
    // v4 resolveInteraction handler 经此投递应答（v4 原生基础设施，非过渡钩子）。
    interactions: context.v4Interactions,
    logger: {
      info: (message, fields) => context.logger?.info(message, fields),
      warn: (message, fields) => context.logger?.warn(message, fields),
    },
    ...createV4QueryHost(context),
    ...createV4AdmissionHost(context, (sessionId) => persistentCommands.invalidate(sessionId)),
    recordPersistentCommandFact: async (sessionId, source, ack, metadata) => {
      const store = context.deps.sessionStore;
      const live = context.sessions.get(sessionId);
      const stored = await store?.getSession(sessionId as SessionId);
      if (!store || (!live && !stored)) {
        throw new Error("fault.command.persistentFactSessionNotFound");
      }
      await savePersistentCommandFact(store, sessionId as SessionId, source, ack, metadata);
      const workspacePath = live?.workspace.workspacePath ?? stored?.directory;
      if (!workspacePath) throw new Error("fault.command.persistentFactWorkspaceMissing");
      const workspaceIdentity = live?.workspace.workspaceIdentity ?? stored?.workspaceID;
      await persistentCommands.record(
        {
          workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity: String(workspaceIdentity) } : {}),
        },
        sessionId,
        source,
        ack,
      );
    },
    ...createV4SessionHost(context, autoDrainV4QueueIfReady),
    ...createV4ForkHost(context),
  };
  nativeExecutor = new V4CommandExecutor(coreHost);
  return new ConversationV4Gateway(
    {
      validateCommandAdmission: async ({ sessionId, type }) => {
        if (!sessionId) return null;
        if (isChildExecutionCommand(type)) return readChildInputFault(context, sessionId);
        if (
          (type === "applyFileRewind" || type === "setAssistantFeedback") &&
          !context.sessions.has(sessionId)
        ) {
          // 冷查询也能建立投影。文件回退和反馈的历史例外只属于 child，
          // 避免根会话尚未恢复时通过历史命令写入。
          const stored = await context.deps.sessionStore?.getSession(sessionId as SessionId);
          if (!context.sessions.has(sessionId) && !isReadOnlyChildTaskType(stored?.taskType))
            return {
              reasonCode: "proto.sessionNotFound",
              message: "Open the conversation before changing its history.",
            };
        }
        return null;
      },
      supportsHistoricalFileRewind: Boolean(
        context.deps.sessionStore?.saveSessionEntry &&
        context.deps.conversationReadPorts?.fileSystemPort.writeTextFile &&
        context.deps.conversationReadPorts.fileSystemPort.removeFile,
      ),
      supportsHistoricalFeedback: Boolean(context.deps.sessionStore?.saveMessage),
      cliVersion: context.deps.version,
      sessionExists: (sessionId) => context.sessions.has(sessionId),
      validateConversationReadScope: async (sessionId, workspace, requireStoredScope) => {
        const stored = await context.deps.sessionStore?.getSession(sessionId as SessionId);
        if (
          requireStoredScope ||
          isReadOnlyChildTaskType(context.sessions.get(sessionId)?.taskType ?? stored?.taskType)
        )
          await resolveConversationReadWorkspace(context, sessionId, stored, workspace);
      },
      onDebug: (message) => log?.debug(message),
      releaseDetachedSessionEvents: (parentSessionId, childSessionId) => {
        const parentRecord = context.sessions.get(parentSessionId);
        parentRecord?.eventStore.deleteSession?.(childSessionId as SessionId);
      },
      onTargetCompleted: (sessionId) => {
        const record = context.sessions.get(sessionId);
        if (!record) return;
        void Promise.resolve()
          .then(() => autoDrainV4QueueIfReady(record))
          .catch((error: unknown) => {
            context.logger?.warn("v4 auto-drain reevaluation after target completion failed", {
              error: error instanceof Error ? error.message : String(error),
              event: "v4.queue.auto_drain_target_reeval_failed",
              sessionId,
            });
          });
      },
      observeColdSessionForRead: (sessionId, workspace) =>
        observeColdSessionForRead(context, sessionId, workspace),
      acquireBackgroundActivationLease: async (sessionId) => {
        if (!context.sessionResidentPool) return () => {};
        if (!context.sessionResidentPool.isIdle(0)) return null;
        return await context.sessionResidentPool.acquireOperation(sessionId);
      },
      // Gateway 的单一 READY promise 负责并发与水位；binder 只恢复 runtime。
      resumePersistedSession: async (
        sessionId,
        resumeThoughtLevel,
        workspace?: LCodeWorkspaceRef,
      ) => {
        const persisted = await context.deps.sessionStore?.getSession(sessionId as SessionId);
        if (!persisted) {
          context.logger?.warn("LCode Protocol v4 cold resume has no persisted session", {
            activeSessionCount: context.sessions.size,
            event: "lcode_protocol.v4.resume_persisted_missing",
            module: "bootstrap.lcode_protocol",
            sessionId,
          });
          return { status: "notFound" };
        }
        // child 冷详情只重建投影；创建执行 record 曾堵住同 ID actor 重挂并复活旧 turn 权限。
        if (isReadOnlyChildTaskType(persisted.taskType)) {
          await resolveConversationReadWorkspace(context, sessionId, persisted, workspace);
          return { status: "observed" };
        }
        try {
          const activated = await activateSessionForResume(
            context,
            {
              sessionId,
              // 保留请求 attachment 的身份，旧会话继续使用持久化位置回退。
              ...(workspace ? { workspace } : {}),
              ...(resumeThoughtLevel ? { thoughtLevel: resumeThoughtLevel } : {}),
            },
            { reusePersistedMessages: true },
          );
          return {
            status: "resumed",
            persistedMessages: activated.persistedMessages,
            ...(activated.persistedMessagesReloadRequired
              ? { persistedMessagesReloadRequired: true }
              : {}),
          };
        } catch (error) {
          const worktreeFault = executionSetRecoveryFaultSchema.safeParse(
            error instanceof ProtocolRequestError ? error.data : undefined,
          );
          if (worktreeFault.success) {
            // 恢复失败只投影已验证的历史。错误返回不能获得运行时、checkout 或写权限。
            const stored = await context.deps.sessionStore?.getSession(sessionId as SessionId);
            await resolveConversationReadWorkspace(context, sessionId, stored, workspace);
            return { status: "observed", worktreeRecoveryRequired: worktreeFault.data.message };
          }
          if (!(error instanceof WorkflowExecutionOwnerError)) throw error;
          // 历史读取不依赖执行权。降级前仍需验证绑定，避免冷恢复单飞绕过作用域。
          const stored = await context.deps.sessionStore?.getSession(sessionId as SessionId);
          await resolveConversationReadWorkspace(context, sessionId, stored, workspace);
          log?.info("Opened persisted conversation without workflow execution ownership", {
            event: "lcode_protocol.v4.history_workflow_owner_unavailable",
            reasonCode: error.code,
            unknownCause: error.unknownCause,
            sessionId,
          });
          return { status: "observed", workflowOwnerUnavailable: error.code };
        }
      },
      emitWireFrame: (wire) =>
        context.notify({
          method: V4_NOTIFICATIONS.conversationFrame,
          params: wire,
        }),
      emitLocalTtftFacts: (facts) =>
        context.notify({ method: V4_NOTIFICATIONS.localTtftFacts, params: facts }),
      emitConversationTelemetryFact: (fact) =>
        context.notify({
          method: V4_NOTIFICATIONS.conversationTelemetryFact,
          params: fact,
        }),
      emitCuaPermissionObservation: (observation) =>
        context.notify({
          method: V4_NOTIFICATIONS.cuaPermissionObservation,
          params: observation,
        }),
      ...createV4SessionIndexHost(context),
      // 回落面已清零（20 命令全部原生）：supports 未命中（未知命令类型）→
      // notImplemented → ACK failed fault.command.notImplemented。
      executeCommand: (envelope, admission) =>
        nativeExecutor.supports(envelope.type)
          ? nativeExecutor.execute(envelope, admission)
          : Promise.reject(new V4CommandNotImplementedError(envelope.type)),
      admitCommandInput: async (envelope, admission) => {
        // 仅隐藏 composer 不能阻止旧 child 标签页续聊。类型准入必须早于
        // ledger/输入历史写入；detached child 没有 record 时只查元数据，不激活第二个 runtime。
        if (envelope.sessionId && isChildExecutionCommand(envelope.type)) {
          const fault = await readChildInputFault(context, envelope.sessionId);
          if (fault)
            throw Object.assign(new Error(fault.message), { reasonCode: fault.reasonCode });
        }
        if (!isConversationInputAdmissionCommand(envelope.type)) return null;
        if (!envelope.sessionId) return null;
        return (
          (await coreHost.admitInputCommand?.(envelope, envelope.sessionId, admission)) ?? null
        );
      },
      cancelCommandInput: async (envelope, queueItemId, reason) => {
        if (!envelope.sessionId) return;
        await coreHost.cancelInputCommand?.(envelope.sessionId, queueItemId, reason);
      },
      terminateTurnForProjectionFault: (sessionId, reasonCode) => {
        const record = context.sessions.get(sessionId);
        if (!record) return;
        // 原因：V4 原生 prompt 已由 Core foreground execution 托管，不再写入 record.activeAbortController，
        // 旧实现仅中止 activeAbortController 导致投影越过 16MiB 时静默空返回、会话无法熔断并持续丢事件。
        // 修复依据：优先通过 Core 的 stopActiveForegroundExecution 透传外部 fault 原因（使 Core 落盘
        // TurnError 而非用户取消），同时保留旧 controller 中止兼容 compact/legacy 路径。
        const faultError = createExternalTurnFaultError(reasonCode);
        record.app.runtime?.stopActiveForegroundExecution?.({
          reason: reasonCode,
          abortReason: faultError,
        });
        const controller = record.activeAbortController;
        if (controller && !controller.signal.aborted) {
          controller.abort(faultError);
        }
      },
      // commands/query 持久化 fallback：同 session 首次查询惰性建索引，后续四个来源
      // 共用该索引；anchor/marker/child/discarded 写入走 record 增量更新。
      lookupTranscriptCommand: (key) =>
        key.sessionId === null
          ? lookupGlobalCreateSessionCommand(context.deps.sessionStore, key.commandId)
          : persistentCommands.lookup("transcript", key),
      lookupTimelineCommand: (key) => persistentCommands.lookup("timeline", key),
      lookupChildCommand: (key) => persistentCommands.lookup("child", key),
      lookupDiscardedCommand: (key) => persistentCommands.lookup("discarded", key),
      invalidatePersistentCommandFacts: (sessionId) => persistentCommands.invalidate(sessionId),
      ...createV4ReadHost(context),
      ...createV4HydrationHost(context, log),
      onContentRepairResult: (result) =>
        context.logger?.info("LCode Protocol v4 content repair finished", {
          ...result,
          event: "lcode_protocol.v4.content_repair_finished",
          module: "bootstrap.lcode_protocol",
        }),
      onError: (scope, error, errorContext) =>
        context.logger?.warn("LCode Protocol v4 gateway error", {
          ...errorContext,
          error: error instanceof Error ? error.message : String(error),
          event: "lcode_protocol.v4.gateway_error",
          module: "bootstrap.lcode_protocol",
          scope,
        }),
    },
    { deferredPrewarmDelayMs: 200 },
  );
}
