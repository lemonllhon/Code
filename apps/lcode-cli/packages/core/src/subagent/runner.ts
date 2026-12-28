/* eslint-disable max-lines -- subagent runner 集中维护前台/后台生命周期、registry 与 notification 顺序，拆分前需要先稳定生命周期边界。 */
// ============================================================
// Subagent Runner
// ============================================================

import {
  AgentErrorCode,
  CoreErrorType,
  DEFAULT_MODEL_STREAM_IDLE_TIMEOUT_MS,
  SessionEventType,
  createChildTraceContext,
  createCoreError,
  createSessionEvent,
  createSessionId,
  createTraceId,
  isCoreError,
  traceContextToLogContext,
  type AgentBackgroundedOutput,
  type AgentObservedFile,
  type BackgroundResultOriginMeta,
  type AgentCompletedOutput,
  type AgentOutput,
  type Logger,
  type SessionEvent,
  type SessionId,
  type SubagentLaunchOptions,
  type SubagentLaunchRequest,
  type SubagentPort,
  type SubagentRunOptions,
  type SubagentRunRequest,
  type SubagentSendMessageOptions,
  type SubagentSendMessageRequest,
  type SubagentSendMessageResult,
  type SubagentStartOptions,
  type SubagentStartRequest,
  type SubagentStopOptions,
  type SubagentTaskSnapshot,
  type SubagentWaitOptions,
  type TraceContext,
} from "@lcode/contracts";
import type { BuiltInSubagentModelSelectionOverrides } from "@lcode/shared";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  isBuiltInExploreAgentProfile,
  normalizeAgentProfiles,
  type AgentProfile,
} from "./profile.js";
import { EXPLORE_AGENT_ALLOWED_TOOLS } from "./explore-tools.js";
import { formatLocalAgentTaskNotification } from "./completion-notification.js";
import { createRuntimeTaskPendingMessage } from "./pending-message.js";
import { resolveAgentProfileForRequest } from "./request-profile.js";
import { filterSubagentChildToolNames } from "./tool-policy.js";
import { foregroundAgentError, subagentFailure } from "./terminal-failure.js";
import {
  InMemoryRuntimeTaskRegistry,
  isTerminalRuntimeTask,
  type RuntimeTaskMessageSink,
  type RuntimeTaskPendingMessage,
  type RuntimeTaskRegistry,
  type RuntimeTaskSnapshot,
} from "../runtime-task/registry.js";
import { findWritableScopeConflict, normalizeSubagentWritablePaths } from "./write-scope.js";
import { aggregateSubagentModelUsage, resolveSubagentToolUseCount } from "./usage-aggregation.js";

export interface ExploreSubagentRuntimeRequest {
  orchestration?: SubagentRunRequest["orchestration"];
  agentId: string;
  agentType: string;
  allowedTools: readonly string[];
  /** 每次读取都返回 runtime task registry 的当前 foreground/background 状态。 */
  background: boolean;
  disallowedTools?: readonly string[];
  sessionId: SessionId;
  description: string;
  maxTurns?: number;
  /** child session 已持久化且可被 projection/query 读取后、首次模型执行前调用。 */
  onSessionReady?: () => Promise<void>;
  permissionMode?: AgentProfile["permissionMode"];
  prompt: string;
  profile: AgentProfile;
  registerMessageSink?: (sink: RuntimeTaskMessageSink) => void;
  reportActivity?: () => void;
  resumeFromStore?: boolean;
  systemPrompt?: string;
  workingDirectory: string;
  workspaceRoot: string;
  forkContext?: boolean;
  writablePaths?: readonly string[];
  traceContext: TraceContext;
}

export interface ExploreSubagentRuntimeResult {
  response: string;
  traceId: TraceContext["traceId"];
  events: SessionEvent[];
  observedFiles?: AgentObservedFile[];
}

export interface ParentTaskNotificationCommand {
  originMeta: BackgroundResultOriginMeta;
  text: string;
  traceContext: TraceContext;
  taskId: string;
}

export type EnqueueParentTaskNotification = (
  notification: ParentTaskNotificationCommand,
) => undefined;

export interface RuntimeTaskTerminalCleanupConfig {
  /** 清理父 execution policy 中已经进入 registry 终态的 task target。 */
  release(taskId: string, traceContext: TraceContext): Promise<void>;
  /** 同步把未完成清理登记到父 Runtime residency，直到 release 成功。 */
  retain(work: Promise<void>): void;
  /** 测试可注入确定性调度；生产 timer 在 durable cleanup 成功前保持进程存活。 */
  scheduleRetry?(retry: () => void, delayMs: number): void;
}

export interface ExploreSubagentPortOptions {
  runExploreAgent: (
    request: ExploreSubagentRuntimeRequest,
    options?: SubagentRunOptions,
  ) => Promise<ExploreSubagentRuntimeResult>;
  emitParentEvent: (event: SessionEvent, traceContext: TraceContext) => Promise<void>;
  // background completion 必须同步写入父 runtime command queue；
  // 返回 undefined 可让 TypeScript 拒绝 async enqueue，避免 fake-notified。
  enqueueParentTaskNotification?: EnqueueParentTaskNotification;
  outputRootDir?: string;
  profiles?: readonly AgentProfile[];
  getProfiles?: () => readonly AgentProfile[];
  getAssignedProfiles?: () => Promise<readonly AgentProfile[]>;
  builtInModelSelectionOverrides?: BuiltInSubagentModelSelectionOverrides;
  getBuiltInModelSelectionOverrides?: () => BuiltInSubagentModelSelectionOverrides | undefined;
  runtimeTaskRegistry?: RuntimeTaskRegistry;
  createAgentId?: () => string;
  getAllowedTools?: (profile: AgentProfile) => readonly string[];
  inactivityTimeoutMs?: number;
  autoBackgroundMs?: number;
  /** Runtime shutdown 第一拍关闭新执行准入，避免 stable drain 返回后又登记 store work。 */
  acceptRun?: () => boolean;
  /** subagent prelaunch、foreground 物理执行与 background finalizer 都必须阻止父 Runtime 提前关 store。 */
  retainBackgroundRunSettlement?: (work: Promise<void>) => void;
  /** registry 终态 cleanup 的 release、retry 与父 Runtime residency 接线。 */
  runtimeTaskTerminalCleanup?: RuntimeTaskTerminalCleanupConfig;
  logger?: Logger;
}

interface RuntimeTaskTerminalCleanupOwner {
  complete(lifecycle: Pick<SubagentLifecycle, "agentId" | "runTraceContext">): Promise<void>;
  settleTask(taskId: string): Promise<void>;
}

interface ExploreSubagentRunnerOptions extends ExploreSubagentPortOptions {
  backgroundRunSettlements: Map<string, Promise<void>>;
  taskMutations: Map<string, Promise<void>>;
  terminalCleanupOwner: RuntimeTaskTerminalCleanupOwner;
}

export function createExploreSubagentPort(inputOptions: ExploreSubagentPortOptions): SubagentPort {
  const options: ExploreSubagentRunnerOptions = {
    ...inputOptions,
    backgroundRunSettlements: new Map(),
    taskMutations: new Map(),
    terminalCleanupOwner: createRuntimeTaskTerminalCleanupOwner(inputOptions),
  };
  const registry = options.runtimeTaskRegistry ?? new InMemoryRuntimeTaskRegistry();
  const abortControllers = new Map<string, AbortController>();
  const foregroundRuns = new Map<string, Promise<void>>();
  const staticProfiles = normalizeAgentProfiles(options.profiles ?? [], {
    builtInModelSelectionOverrides: options.builtInModelSelectionOverrides,
  });
  const getActiveProfiles = (): AgentProfile[] =>
    options.getProfiles || options.getBuiltInModelSelectionOverrides
      ? normalizeAgentProfiles(options.getProfiles?.() ?? options.profiles ?? [], {
          builtInModelSelectionOverrides:
            options.getBuiltInModelSelectionOverrides?.() ?? options.builtInModelSelectionOverrides,
        })
      : staticProfiles;
  const autoBackgroundMs = normalizeAutoBackgroundMs(options.autoBackgroundMs);
  const assignedProfiles = async () =>
    options.getAssignedProfiles
      ? normalizeAgentProfiles(await options.getAssignedProfiles(), {
          builtInModelSelectionOverrides: options.getBuiltInModelSelectionOverrides?.(),
        })
      : getActiveProfiles();

  const port: SubagentPort & { start: NonNullable<SubagentPort["start"]> } = {
    async launch(
      rawRequest: SubagentLaunchRequest,
      launchOptions?: SubagentLaunchOptions,
    ): Promise<AgentOutput> {
      const { profile, request } = resolveAgentProfileForRequest(getActiveProfiles(), rawRequest);
      const executionRequest = toSubagentExecutionRequest(request);
      // 依赖汇合使用真实的完成结果；profile 默认后台不能让未完成的编排步骤提前通过。
      const backgroundRequested =
        rawRequest.runInBackground === true ||
        (!request.orchestration && profile.background === true);
      if (backgroundRequested) {
        if (launchOptions?.modelOverride?.background === "deny") {
          // 单次执行的模型与动态鉴权不能脱离父 loop 生命周期进入后台。
          throw createCoreError(
            CoreErrorType.ToolExecutionFailed,
            "Idle-time tasks do not support background agents. Run this agent in the foreground.",
            {
              context: {
                code: AgentErrorCode.BACKGROUND_UNAVAILABLE,
                agentType: rawRequest.agentType,
                parentToolCallId: rawRequest.parentToolCallId,
              },
              recoverable: true,
            },
          );
        }
        return port.start(executionRequest, {
          signal: launchOptions?.signal,
          ...(launchOptions?.model ? { model: launchOptions.model } : {}),
        });
      }
      return port.run(executionRequest, launchOptions);
    },

    async run(
      rawRequest: SubagentRunRequest,
      runOptions?: SubagentRunOptions,
    ): Promise<AgentOutput> {
      assertSubagentRunAdmission(options);
      const { profile, request: resolvedRequest } = resolveAgentProfileForRequest(
        rawRequest.orchestration ? await assignedProfiles() : getActiveProfiles(),
        rawRequest,
      );
      if (rawRequest.orchestration) assertSubagentRunAdmission(options);
      const writablePaths = normalizeSubagentWritablePaths(
        resolvedRequest.writablePaths,
        resolvedRequest.workingDirectory,
        resolvedRequest.workspaceRoot,
      );
      const request =
        writablePaths === undefined ? resolvedRequest : { ...resolvedRequest, writablePaths };
      assertNoWritableScopeConflict(registry, request);
      const lifecycle = createSubagentLifecycle(options, request, profile);
      const startedAt = new Date(lifecycle.startedAt);
      const runMethodSettled = createSubagentSessionReadyGate();
      let physicalRunSettlement: Promise<void> = Promise.resolve();
      const fullRunSettlement = runMethodSettled.promise.then(() => physicalRunSettlement);
      // foreground 的工具调用可在 abort guard 后先返回，但同 taskId 的 resume 与父 Runtime
      // 关闭都必须等底层 child、artifacts、terminal side effects 真正退出。
      trackBackgroundRunSettlement(options, lifecycle, fullRunSettlement);
      try {
        await writeAgentMetadataFile(lifecycle, request, "running");
        assertSubagentRunAdmission(options);
        // 必须在 await 之后、registry.register 之前再做一次同步冲突复核，防止同批并发启动穿过 await 竞态。
        assertNoWritableScopeConflict(registry, request);
        registry.register(
          createRuntimeTaskSnapshot({
            isBackgrounded: false,
            lifecycle,
            request,
            startedAt,
            status: "running",
          }),
        );

        const taskAbort = createSubagentTaskAbortController(
          abortControllers,
          lifecycle.agentId,
          runOptions?.signal,
        );
        const hasForegroundModelOverride =
          runOptions?.modelOverride !== undefined || !!request.orchestration;
        if (hasForegroundModelOverride) {
          foregroundRuns.set(lifecycle.agentId, runMethodSettled.promise);
        }
        const activityWatchdog = createSubagentActivityWatchdog({
          abort: taskAbort.abort,
          lifecycle,
          logger: options.logger,
          request,
          signal: taskAbort.signal,
          timeoutMs: options.inactivityTimeoutMs ?? DEFAULT_MODEL_STREAM_IDLE_TIMEOUT_MS,
        });
        const readyGate = createSubagentSessionReadyGate();
        // child persistence/resume 可能在 onSessionReady 前永久挂起；watchdog 和
        // abort guard 必须覆盖完整 setup，而不能把 Ready 当成取消能力的安装边界。
        activityWatchdog.start();
        const completionPromise = runAgentToCompletion(
          options,
          request,
          lifecycle,
          registry,
          {
            signal: taskAbort.signal,
            ...(runOptions?.model ? { model: runOptions.model } : {}),
            ...(runOptions?.modelOverride ? { modelOverride: runOptions.modelOverride } : {}),
          },
          {
            reportActivity: activityWatchdog.reportActivity,
          },
          {
            onSessionReady: async () => {
              await emitSubagentEvent(
                options,
                SessionEventType.SubagentSpawned,
                request,
                lifecycle.runTraceContext,
                {
                  agentId: lifecycle.agentId,
                  agentType: request.agentType,
                  childSessionId: lifecycle.childSessionId,
                  ...(request.orchestration
                    ? {
                        orchestrationTaskId: request.orchestration.id,
                        lifecycleId: lifecycle.runTraceContext.spanId,
                      }
                    : {}),
                  description: request.description,
                  prompt: request.prompt,
                  parentToolCallId: request.parentToolCallId,
                  ...(request.waveId ? { waveId: request.waveId } : {}),
                  status: "running",
                  allowedTools: [...resolveAllowedTools(profile, options)],
                  model: spawnedModel(
                    registry.get(lifecycle.agentId)?.modelSelection ?? profile.modelSelection,
                  ),
                },
              );
              readyGate.resolve();
            },
          },
        );
        physicalRunSettlement = completionPromise.then(
          () => undefined,
          () => undefined,
        );
        void completionPromise.catch((error: unknown) => readyGate.reject(error));
        try {
          await guardSubagentPromiseWithAbort(
            readyGate.promise,
            request,
            lifecycle,
            taskAbort.signal,
          );
        } catch (error) {
          activityWatchdog.stop();
          taskAbort.abort(error);
          taskAbort.dispose();
          removeRuntimeTaskExecutionIfNonterminal(registry, lifecycle);
          await completeRuntimeTaskFailoverTarget(options, lifecycle);
          throw error;
        }

        options.logger?.info("Explore subagent spawned", {
          ...traceContextToLogContext(lifecycle.runTraceContext),
          agentId: lifecycle.agentId,
          agentType: request.agentType,
          event: "subagent.spawned",
          module: "core.subagent",
          parentToolCallId: request.parentToolCallId,
          status: "started",
        });
        const guardedCompletionPromise = guardSubagentPromiseWithAbort(
          completionPromise,
          request,
          lifecycle,
          taskAbort.signal,
        );

        let autoBackgroundTimer: AutoBackgroundTimer | undefined;
        try {
          autoBackgroundTimer =
            !hasForegroundModelOverride && autoBackgroundMs !== undefined
              ? createAutoBackgroundTimer(
                  registry,
                  lifecycle.agentId,
                  autoBackgroundMs,
                  taskAbort.signal,
                )
              : undefined;
          const backgroundRequestPromise = !hasForegroundModelOverride
            ? registry
                .waitForBackgroundRequest(lifecycle.agentId, { signal: taskAbort.signal })
                .then((task) => ({
                  kind: task ? ("backgrounded" as const) : ("ignored" as const),
                }))
            : undefined;
          const winner = await Promise.race([
            guardedCompletionPromise.then((completed) => ({
              completed,
              kind: "completed" as const,
            })),
            ...(backgroundRequestPromise ? [backgroundRequestPromise] : []),
            ...(autoBackgroundTimer ? [autoBackgroundTimer.promise] : []),
          ]);

          if (winner.kind === "backgrounded") {
            taskAbort.detachParent();
            activityWatchdog.stop();
            const settlement = completionPromise
              .then((completed) =>
                finalizeBackgroundCompletion(options, request, lifecycle, registry, completed),
              )
              .catch((error) =>
                finalizeBackgroundFailure(options, request, lifecycle, registry, error),
              )
              .finally(taskAbort.dispose);
            trackBackgroundRunSettlement(options, lifecycle, settlement);
            return createAgentBackgroundedOutput(request, lifecycle);
          }

          const completed =
            winner.kind === "completed" ? winner.completed : await guardedCompletionPromise;
          autoBackgroundTimer?.cancel();
          activityWatchdog.stop();

          await writeCompletedAgentArtifacts(lifecycle, request, completed.output);
          const terminalTask = commitRuntimeTaskTerminal(registry, lifecycle, (task) => ({
            ...withoutRuntimeMessageState(task),
            status: "completed",
            completedAt: new Date(),
            output: completed.output,
            usage: {
              durationMs: completed.output.totalDurationMs,
              modelUsage: completed.output.usage,
              toolUseCount: completed.output.totalToolUseCount,
              totalTokens: completed.output.totalTokens,
            },
          }));
          taskAbort.dispose();
          // 写产物时用户仍能停止本代执行。只有赢得终态提交的结果可用于放行编排依赖。
          if (!terminalTask && request.orchestration) {
            throw createCoreError(CoreErrorType.ToolCancelled, "Assigned agent was cancelled", {
              context: { agentId: lifecycle.agentId, parentToolCallId: request.parentToolCallId },
              recoverable: true,
            });
          }
          if (!terminalTask) return completed.output;
          await completeRuntimeTaskFailoverTarget(options, lifecycle);

          await emitSubagentEvent(
            options,
            SessionEventType.SubagentStopped,
            request,
            lifecycle.runTraceContext,
            {
              agentId: lifecycle.agentId,
              agentType: request.agentType,
              childSessionId: lifecycle.childSessionId,
              parentToolCallId: request.parentToolCallId,
              status: "completed",
              totalDurationMs: completed.output.totalDurationMs,
              totalToolUseCount: completed.output.totalToolUseCount,
              totalTokens: completed.output.totalTokens,
            },
          );

          options.logger?.info("Explore subagent completed", {
            ...traceContextToLogContext(lifecycle.runTraceContext),
            agentId: lifecycle.agentId,
            durationMs: completed.output.totalDurationMs,
            event: "subagent.completed",
            module: "core.subagent",
            status: "completed",
            totalToolUseCount: completed.output.totalToolUseCount,
            totalTokens: completed.output.totalTokens,
          });

          return completed.output;
        } catch (error) {
          activityWatchdog.stop();
          taskAbort.dispose();
          const totalDurationMs = Date.now() - lifecycle.startedAt;
          // 保留原始子错误供工具结果与任务记录使用，卡片只投影稳定分类。
          const { errorMessage, failure } = subagentFailure(error);
          const current = registry.get(lifecycle.agentId);
          if (
            isRuntimeTaskExecutionCurrent(current, lifecycle) &&
            !isTerminalRuntimeTask(current)
          ) {
            await writeFailedAgentArtifacts(lifecycle, request, errorMessage);
            const terminalTask = commitRuntimeTaskTerminal(registry, lifecycle, (task) => ({
              ...withoutRuntimeMessageState(task),
              status: "failed",
              completedAt: new Date(),
              error: errorMessage,
              usage: {
                durationMs: totalDurationMs,
              },
            }));
            if (terminalTask) {
              await completeRuntimeTaskFailoverTarget(options, lifecycle);
              await emitSubagentEvent(
                options,
                SessionEventType.SubagentStopped,
                request,
                lifecycle.runTraceContext,
                {
                  agentId: lifecycle.agentId,
                  agentType: request.agentType,
                  childSessionId: lifecycle.childSessionId,
                  parentToolCallId: request.parentToolCallId,
                  status: "failed",
                  summaryText: failure.reason,
                  totalDurationMs,
                  error: errorMessage,
                },
              );
            }
          }

          throw foregroundAgentError(error, {
            agentId: lifecycle.agentId,
            agentType: request.agentType,
            parentToolCallId: request.parentToolCallId,
          });
        } finally {
          activityWatchdog.stop();
          autoBackgroundTimer?.cancel();
        }
      } finally {
        if (foregroundRuns.get(lifecycle.agentId) === runMethodSettled.promise)
          foregroundRuns.delete(lifecycle.agentId);
        runMethodSettled.resolve();
      }
    },

    async start(
      rawRequest: SubagentStartRequest,
      startOptions?: SubagentStartOptions,
    ): Promise<AgentBackgroundedOutput> {
      if (rawRequest.orchestration) {
        throw createCoreError(
          CoreErrorType.ConfigurationError,
          "Assigned steps must run in the foreground",
          { recoverable: true },
        );
      }
      assertSubagentRunAdmission(options);
      const { profile, request: resolvedRequest } = resolveAgentProfileForRequest(
        getActiveProfiles(),
        rawRequest,
      );
      const writablePaths = normalizeSubagentWritablePaths(
        resolvedRequest.writablePaths,
        resolvedRequest.workingDirectory,
        resolvedRequest.workspaceRoot,
      );
      const request =
        writablePaths === undefined ? resolvedRequest : { ...resolvedRequest, writablePaths };
      assertNoWritableScopeConflict(registry, request);
      const lifecycle = createSubagentLifecycle(options, request, profile);
      const startedAt = new Date(lifecycle.startedAt);
      const output = createAgentBackgroundedOutput(request, lifecycle);
      const settlePrelaunch = retainBackgroundPrelaunch(options);
      try {
        await writeAgentMetadataFile(lifecycle, request, "running");
        assertSubagentRunAdmission(options);
        assertNoWritableScopeConflict(registry, request);
        // metadata 是最后一个异步准备。此后到 settlement retain 之间不能再 await，
        // 否则 shutdown stable drain 可能观察为空后才出现 provider work。
        registry.register(
          createRuntimeTaskSnapshot({
            isBackgrounded: true,
            lifecycle,
            request,
            startedAt,
            status: "running",
          }),
        );
        const taskAbort = createSubagentTaskAbortController(abortControllers, lifecycle.agentId);
        if (startOptions?.signal?.aborted) {
          taskAbort.abort(startOptions.signal.reason);
        }
        const readyGate = createSubagentSessionReadyGate();
        const settlement = runBackgroundAgent(
          options,
          request,
          lifecycle,
          registry,
          {
            signal: taskAbort.signal,
            ...(startOptions?.model ? { model: startOptions.model } : {}),
          },
          {
            onSessionReady: async () => {
              await emitSubagentEvent(
                options,
                SessionEventType.SubagentSpawned,
                request,
                lifecycle.runTraceContext,
                {
                  agentId: lifecycle.agentId,
                  agentType: request.agentType,
                  background: true,
                  childSessionId: lifecycle.childSessionId,
                  description: request.description,
                  prompt: request.prompt,
                  parentToolCallId: request.parentToolCallId,
                  ...(request.waveId ? { waveId: request.waveId } : {}),
                  status: "running",
                  allowedTools: [...resolveAllowedTools(profile, options)],
                  outputFile: lifecycle.outputFile,
                  model: spawnedModel(
                    registry.get(lifecycle.agentId)?.modelSelection ?? profile.modelSelection,
                  ),
                },
              );
              readyGate.resolve();
            },
            onSessionStartFailed: readyGate.reject,
          },
          taskAbort.dispose,
        );
        trackBackgroundRunSettlement(options, lifecycle, settlement);
        settlePrelaunch();
        try {
          await readyGate.promise;
        } catch (error) {
          taskAbort.abort(error);
          removeRuntimeTaskExecutionIfNonterminal(registry, lifecycle);
          await completeRuntimeTaskFailoverTarget(options, lifecycle);
          throw error;
        }

        options.logger?.info("Explore subagent background task started", {
          ...traceContextToLogContext(lifecycle.runTraceContext),
          agentId: lifecycle.agentId,
          agentType: request.agentType,
          event: "subagent.background.started",
          module: "core.subagent",
          parentToolCallId: request.parentToolCallId,
          status: "started",
        });
        return output;
      } finally {
        settlePrelaunch();
      }
    },

    async getTask(taskId: string): Promise<SubagentTaskSnapshot | undefined> {
      return registry.get(taskId);
    },

    async backgroundTask(taskId: string): Promise<SubagentTaskSnapshot | undefined> {
      if (foregroundRuns.has(taskId)) {
        return registry.get(taskId);
      }
      registry.requestBackground(taskId);
      return registry.get(taskId);
    },

    async waitForTask(
      taskId: string,
      waitOptions?: SubagentWaitOptions,
    ): Promise<SubagentTaskSnapshot | undefined> {
      return registry.waitForTerminal(taskId, { signal: waitOptions?.signal });
    },

    async stopTask(
      taskId: string,
      stopOptions?: SubagentStopOptions,
    ): Promise<SubagentTaskSnapshot | undefined> {
      return mutateSubagentTask(options, taskId, async () => {
        if (stopOptions?.signal?.aborted) {
          throw stopOptions.signal.reason ?? new Error("Subagent stop aborted");
        }
        const task = registry.get(taskId);
        if (!task || task.type !== "local_agent") return task;
        if (stopOptions?.expectedAttempt && task.lifecycleId !== stopOptions.expectedAttempt)
          return;
        if (isTerminalRuntimeTask(task)) return task;

        const stopped = createStoppedTask(registry, task);
        if (!stopped) return registry.get(taskId);
        const abort = () => {
          abortControllers.get(taskId)?.abort(new Error(`${stopped.task.error}: ${taskId}`));
          abortControllers.delete(taskId);
        };
        return finalizeStopped(options, registry, stopped, abort, foregroundRuns.get(taskId));
      });
    },

    async sendMessage(
      request: SubagentSendMessageRequest,
      sendOptions?: SubagentSendMessageOptions,
    ): Promise<SubagentSendMessageResult> {
      return sendMessageToLocalAgent(
        options,
        sendOptions?.orchestrationControl ? await assignedProfiles() : getActiveProfiles(),
        registry,
        abortControllers,
        request,
        sendOptions,
      );
    },
  };

  return port;
}

interface SubagentLifecycle {
  agentId: string;
  childSessionId: SessionId;
  metadataFile: string;
  outputFile: string;
  taskOutputFile: string;
  profile: AgentProfile;
  startedAt: number;
  runTraceContext: TraceContext;
  childTraceContext: TraceContext;
}

interface AutoBackgroundTimer {
  cancel(): void;
  promise: Promise<{ kind: "backgrounded" | "ignored" }>;
}

interface SubagentTaskAbortHandle {
  abort(reason?: unknown): void;
  detachParent(): void;
  dispose(): void;
  signal: AbortSignal;
}

function createSubagentTaskAbortController(
  abortControllers: Map<string, AbortController>,
  agentId: string,
  parentSignal?: AbortSignal,
): SubagentTaskAbortHandle {
  const controller = new AbortController();
  abortControllers.set(agentId, controller);
  const onParentAbort = (): void => {
    controller.abort(parentSignal?.reason ?? new Error(`Subagent task aborted: ${agentId}`));
  };
  if (parentSignal?.aborted) {
    onParentAbort();
  } else {
    parentSignal?.addEventListener("abort", onParentAbort, { once: true });
  }

  const detachParent = (): void => {
    parentSignal?.removeEventListener("abort", onParentAbort);
  };
  const dispose = (): void => {
    detachParent();
    if (abortControllers.get(agentId) === controller) {
      abortControllers.delete(agentId);
    }
  };

  return {
    abort: (reason?: unknown) => controller.abort(reason),
    detachParent,
    dispose,
    signal: controller.signal,
  };
}

function normalizeAutoBackgroundMs(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.trunc(value);
}

function createAutoBackgroundTimer(
  registry: RuntimeTaskRegistry,
  agentId: string,
  timeoutMs: number,
  signal?: AbortSignal,
): AutoBackgroundTimer {
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resolvePromise!: (value: { kind: "backgrounded" | "ignored" }) => void;

  const complete = (value: { kind: "backgrounded" | "ignored" }): void => {
    if (finished) return;
    finished = true;
    if (timer) clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    resolvePromise(value);
  };
  const onAbort = (): void => {
    complete({ kind: "ignored" });
  };
  const promise = new Promise<{ kind: "backgrounded" | "ignored" }>((resolve) => {
    resolvePromise = resolve;
    if (signal?.aborted) {
      complete({ kind: "ignored" });
      return;
    }

    timer = setTimeout(() => {
      complete({
        kind: registry.requestBackground(agentId) ? "backgrounded" : "ignored",
      });
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

  return {
    cancel: () => complete({ kind: "ignored" }),
    promise,
  };
}

function toSubagentExecutionRequest(request: SubagentLaunchRequest): SubagentRunRequest {
  const { runInBackground: _runInBackground, ...executionRequest } = request;
  return executionRequest;
}

function createSubagentLifecycle(
  options: ExploreSubagentPortOptions,
  request: SubagentRunRequest,
  profile: AgentProfile,
): SubagentLifecycle {
  const agentId = options.createAgentId?.() ?? `agent_${crypto.randomUUID()}`;
  const childSessionId = createSessionId(`subagent_${agentId}`);
  const startedAt = Date.now();
  const agentOutputDir = join(
    options.outputRootDir ?? join(tmpdir(), "lcode-agents"),
    request.sessionId,
    agentId,
  );
  const metadataFile = join(agentOutputDir, "metadata.json");
  const outputFile = join(agentOutputDir, "output.txt");
  const taskOutputFile = join(agentOutputDir, "task.output");
  const runTraceContext = createChildTraceContext(request.trace, {
    sessionId: request.sessionId,
    turnId: request.turnId,
    attributes: {
      agentId,
      agentType: request.agentType,
      parentToolCallId: request.parentToolCallId,
    },
  });
  const childTraceContext = createChildTraceContext(runTraceContext, {
    sessionId: childSessionId,
    turnId: request.turnId,
    attributes: {
      agentId,
      agentType: request.agentType,
      parentSessionId: request.sessionId,
      parentToolCallId: request.parentToolCallId,
    },
  });

  return {
    agentId,
    childSessionId,
    metadataFile,
    outputFile,
    taskOutputFile,
    profile,
    startedAt,
    runTraceContext,
    childTraceContext,
  };
}

function createSubagentLifecycleFromTask(
  options: ExploreSubagentPortOptions,
  request: SubagentRunRequest,
  profile: AgentProfile,
  task: RuntimeTaskSnapshot,
): SubagentLifecycle | undefined {
  if (!task.childSessionId) return undefined;
  const agentId = task.agentId;
  const childSessionId = task.childSessionId;
  const startedAt = Date.now();
  const agentOutputDir = task.outputFile
    ? dirname(task.outputFile)
    : join(options.outputRootDir ?? join(tmpdir(), "lcode-agents"), request.sessionId, agentId);
  const metadataFile = join(agentOutputDir, "metadata.json");
  const outputFile = join(agentOutputDir, "output.txt");
  const taskOutputFile = join(agentOutputDir, "task.output");
  const runTraceContext = createChildTraceContext(request.trace, {
    sessionId: request.sessionId,
    turnId: request.turnId,
    attributes: {
      agentId,
      agentType: request.agentType,
      parentToolCallId: request.parentToolCallId,
      resumed: true,
    },
  });
  const childTraceContext = createChildTraceContext(runTraceContext, {
    sessionId: childSessionId,
    turnId: request.turnId,
    attributes: {
      agentId,
      agentType: request.agentType,
      parentSessionId: request.sessionId,
      parentToolCallId: request.parentToolCallId,
      resumed: true,
    },
  });

  return {
    agentId,
    childSessionId,
    metadataFile,
    outputFile,
    taskOutputFile,
    profile,
    startedAt,
    runTraceContext,
    childTraceContext,
  };
}

async function sendMessageToLocalAgent(
  options: ExploreSubagentPortOptions,
  profiles: readonly AgentProfile[],
  registry: RuntimeTaskRegistry,
  abortControllers: Map<string, AbortController>,
  request: SubagentSendMessageRequest,
  sendOptions?: SubagentSendMessageOptions,
): Promise<SubagentSendMessageResult> {
  return mutateSubagentTask(options, request.to, async () => {
    if (sendOptions?.signal?.aborted) {
      return createSendMessageFailure(request, `SendMessage was aborted for ${request.to}.`);
    }

    const task = registry.get(request.to);
    if (!task || task.type !== "local_agent") {
      return createSendMessageFailure(
        request,
        `No active local_agent task found for target ${request.to}.`,
      );
    }

    const control = sendOptions?.orchestrationControl;
    if (
      control &&
      (!task.orchestration ||
        task.lifecycleId !== control.expectedAttempt ||
        control.resume !== isTerminalRuntimeTask(task) ||
        task.branchGeneration !== registry.getActiveBranchGeneration?.() ||
        (control.resume && task.orchestrationUnsafe))
    ) {
      return createSendMessageFailure(request, "Stale or unsafe orchestration attempt");
    }
    if (task.orchestration && isTerminalRuntimeTask(task) && !control) {
      return createSendMessageFailure(request, "Only the user may resume an assigned task");
    }
    const message = createRuntimeTaskPendingMessage(request);
    if (!isTerminalRuntimeTask(task)) {
      return deliverMessageToRunningAgent(registry, task, message);
    }

    return resumeTerminalAgentInBackground(
      options,
      profiles,
      registry,
      abortControllers,
      task,
      request,
      message,
      sendOptions,
    );
  });
}

async function deliverMessageToRunningAgent(
  registry: RuntimeTaskRegistry,
  task: RuntimeTaskSnapshot,
  message: RuntimeTaskPendingMessage,
): Promise<SubagentSendMessageResult> {
  if (task.messageSink) {
    try {
      const delivery = await task.messageSink.send(message);
      return createSendMessageSuccess(task, message, delivery);
    } catch {
      registry.queueMessage(task.taskId, message);
      return createSendMessageSuccess(task, message, "queued");
    }
  }

  registry.queueMessage(task.taskId, message);
  return createSendMessageSuccess(task, message, "queued");
}

async function resumeTerminalAgentInBackground(
  options: ExploreSubagentPortOptions,
  profiles: readonly AgentProfile[],
  registry: RuntimeTaskRegistry,
  abortControllers: Map<string, AbortController>,
  task: RuntimeTaskSnapshot,
  request: SubagentSendMessageRequest,
  message: RuntimeTaskPendingMessage,
  sendOptions?: SubagentSendMessageOptions,
): Promise<SubagentSendMessageResult> {
  assertSubagentRunAdmission(options);
  const profile = profiles.find(
    (candidate) => candidate.name.trim().toLowerCase() === task.agentType.trim().toLowerCase(),
  );
  if (
    !profile ||
    (task.orchestrationProfileId && task.orchestrationProfileId !== profile.agentStateId)
  ) {
    return createSendMessageFailure(
      request,
      `Cannot resume local agent ${task.agentId}: profile ${task.agentType} is unavailable.`,
    );
  }
  const settlePrelaunch = retainBackgroundPrelaunch(options);
  try {
    // stopTask 只提交 registry 终态并发出 abort；provider/child runtime 仍可能迟到 settle。
    // resume 必须等旧 finalizer 的 artifacts、registry CAS 与事件路径全部退出后再注册新代次。
    await settleBackgroundRun(options, task.taskId);
    // 同一 taskId 的 resume 会复用 policy registration。必须先等上一代终态 release 成功，
    // 否则迟到的旧 retry 可能在新 child retain 之后误删新一代 registration。
    await getRuntimeTaskTerminalCleanupOwner(options).settleTask(task.taskId);
    assertSubagentRunAdmission(options);

    const resumeRequest: SubagentRunRequest = {
      sessionId: request.sessionId,
      turnId: request.turnId,
      parentToolCallId: request.parentToolCallId,
      agentType: task.agentType,
      description: request.summary || task.description,
      ...(task.orchestration
        ? {
            orchestration: task.orchestration,
            writablePaths: task.writablePaths,
          }
        : {}),
      prompt: request.message,
      workingDirectory: request.workingDirectory,
      workspaceRoot: request.workspaceRoot,
      trace: request.trace,
    };
    const lifecycle = createSubagentLifecycleFromTask(options, resumeRequest, profile, task);
    if (!lifecycle)
      return createSendMessageFailure(
        request,
        `Cannot resume local agent ${task.agentId}: missing child session id.`,
      );
    const startedAt = new Date(lifecycle.startedAt);
    await writeAgentMetadataFile(lifecycle, resumeRequest, "running", {
      resumedAt: new Date().toISOString(),
      resumedFromMessageId: message.id,
    });
    assertSubagentRunAdmission(options);
    const current = registry.get(task.taskId);
    if (
      !isSameRuntimeTaskExecution(current, task) ||
      !isTerminalRuntimeTask(current) ||
      (task.orchestration &&
        (current.orchestrationUnsafe ||
          current.branchGeneration !== registry.getActiveBranchGeneration?.()))
    ) {
      return createSendMessageFailure(
        request,
        `Cannot resume local agent ${task.agentId}: task execution changed during preparation.`,
      );
    }

    // 第二次 admission 是最后一个异步准备后的 commit gate；register、controller、runner 与
    // settlement retain 必须处于同一同步片，shutdown 才不可能从中间穿过。
    // 恢复时保留实际选模，防止重新注册任务后读取到已变更的项目方案。
    if (task.orchestration) assertNoWritableScopeConflict(registry, resumeRequest);
    registry.register({
      ...createRuntimeTaskSnapshot({
        isBackgrounded: true,
        lifecycle,
        request: resumeRequest,
        startedAt,
        status: "running",
      }),
      modelSelection: sendOptions?.orchestrationControl?.selection ?? current.modelSelection,
      ...(current.orchestration
        ? { orchestrationModelProperties: current.orchestrationModelProperties }
        : {}),
    });
    const taskAbort = createSubagentTaskAbortController(abortControllers, lifecycle.agentId);
    const readyGate = createSubagentSessionReadyGate();
    const settlement = runBackgroundAgent(
      options,
      resumeRequest,
      lifecycle,
      registry,
      { signal: taskAbort.signal, ...(sendOptions?.model ? { model: sendOptions.model } : {}) },
      {
        resumeFromStore: true,
        onSessionReady: async () => {
          await emitSubagentEvent(
            options,
            SessionEventType.SubagentSpawned,
            resumeRequest,
            lifecycle.runTraceContext,
            {
              agentId: lifecycle.agentId,
              agentType: resumeRequest.agentType,
              background: true,
              childSessionId: lifecycle.childSessionId,
              description: resumeRequest.description,
              outputFile: lifecycle.outputFile,
              parentToolCallId: resumeRequest.parentToolCallId,
              ...(resumeRequest.waveId ? { waveId: resumeRequest.waveId } : {}),
              prompt: resumeRequest.prompt,
              resumed: true,
              ...(task.orchestration ? { orchestrationTaskId: task.orchestration.id } : {}),
              model: spawnedModel(registry.get(lifecycle.agentId)?.modelSelection),
              lifecycleId: lifecycle.runTraceContext.spanId,
              status: "running",
            },
          );
          readyGate.resolve();
        },
        onSessionStartFailed: readyGate.reject,
      },
      taskAbort.dispose,
    );
    trackBackgroundRunSettlement(options, lifecycle, settlement);
    settlePrelaunch();
    try {
      await readyGate.promise;
    } catch (error) {
      taskAbort.abort(error);
      restorePreviousTaskIfCurrentExecutionNonterminal(registry, lifecycle, task);
      throw error;
    }
    // terminal 状态属于旧 snapshot，但 resume 输出路径属于新 lifecycle；
    // 旧 snapshot 的可选 outputFile 不能用于本次 provider-visible 结果。
    return createSendMessageSuccess(
      { ...task, outputFile: lifecycle.outputFile },
      message,
      "resumed_background",
    );
  } finally {
    settlePrelaunch();
  }
}

function createSendMessageSuccess(
  task: Pick<RuntimeTaskSnapshot, "agentId" | "outputFile" | "status" | "taskId">,
  message: RuntimeTaskPendingMessage,
  delivery: NonNullable<SubagentSendMessageResult["delivery"]>,
): SubagentSendMessageResult {
  const providerMessage =
    delivery === "queued"
      ? `Message queued for delivery to ${task.agentId} at its next tool round.`
      : delivery === "resumed_background"
        ? `Agent "${task.agentId}" was stopped (${task.status}); resumed it in the background with your message. You'll be notified when it finishes. Output: ${task.outputFile}`
        : `Message ${message.id} was sent to its active turn for local agent ${task.agentId}.`;
  return {
    status: "success",
    messageId: message.id,
    delivery,
    agentId: task.agentId,
    taskId: task.taskId,
    outputFile: task.outputFile,
    message: providerMessage,
  };
}

function createSendMessageFailure(
  request: SubagentSendMessageRequest,
  error: string,
): SubagentSendMessageResult {
  return {
    status: "failed",
    messageId: `msg_${crypto.randomUUID()}`,
    agentId: request.to,
    error,
    message: error,
  };
}

async function runAgentToCompletion(
  options: ExploreSubagentPortOptions,
  request: SubagentRunRequest,
  lifecycle: SubagentLifecycle,
  registry: RuntimeTaskRegistry,
  runOptions?: SubagentRunOptions,
  monitorOptions: { reportActivity?: () => void } = {},
  executionOptions: SubagentExecutionOptions = {},
): Promise<{ events: SessionEvent[]; output: AgentCompletedOutput }> {
  let sessionReady = false;
  const notifySessionReady = async () => {
    if (sessionReady) return;
    await executionOptions.onSessionReady?.();
    sessionReady = true;
  };
  const childResult = await options.runExploreAgent(
    {
      agentId: lifecycle.agentId,
      agentType: request.agentType,
      allowedTools: resolveAllowedTools(lifecycle.profile, options),
      // 显式 background Agent 的 child tool 会被镜像到父会话；
      // 过去丢失这个来源会让父 turn 把仍在运行的 child tool 误当前台孤儿收口。这里必须
      // 保留 getter，foreground 后续转后台时，每条 mirror event 才会读取 registry 当前值，
      // 而不是继续携带 child 启动时的 false 快照。
      get background() {
        return registry.get(lifecycle.agentId)?.isBackgrounded === true;
      },
      disallowedTools: lifecycle.profile.disallowedTools,
      sessionId: lifecycle.childSessionId,
      description: request.description,
      maxTurns: lifecycle.profile.maxTurns,
      onSessionReady: notifySessionReady,
      permissionMode: lifecycle.profile.permissionMode,
      prompt: request.prompt,
      profile: lifecycle.profile,
      orchestration: request.orchestration,
      registerMessageSink: createMessageSinkRegistration(options, lifecycle, registry),
      reportActivity: monitorOptions.reportActivity,
      resumeFromStore: executionOptions.resumeFromStore,
      systemPrompt: lifecycle.profile.systemPrompt,
      workingDirectory: request.workingDirectory,
      workspaceRoot: request.workspaceRoot,
      ...(request.forkContext === true ? { forkContext: true } : {}),
      ...(request.writablePaths ? { writablePaths: request.writablePaths } : {}),
      traceContext: lifecycle.childTraceContext,
    },
    runOptions,
  );
  // 测试桩和旧注入实现可能尚未主动调用 readiness hook；真实 AgentRuntime 会在
  // persist 后调用。回落只保证兼容，不改变生产链路的 persist-before-spawn 顺序。
  await notifySessionReady();

  const usage = aggregateSubagentModelUsage(childResult.events);
  const totalTokens = usage?.totalTokens;
  const totalToolUseCount = resolveSubagentToolUseCount(childResult.events);
  const totalDurationMs = Date.now() - lifecycle.startedAt;

  const output: AgentCompletedOutput = {
    status: "completed",
    agentId: lifecycle.agentId,
    agentType: request.agentType,
    description: request.description,
    prompt: request.prompt,
    content: [
      {
        type: "text",
        text: childResult.response,
      },
    ],
    totalToolUseCount,
    totalDurationMs,
    ...(totalTokens === undefined ? {} : { totalTokens }),
    ...(usage === undefined ? {} : { usage }),
    ...(childResult.observedFiles && childResult.observedFiles.length > 0
      ? { observedFiles: childResult.observedFiles }
      : {}),
  };

  return { events: childResult.events, output };
}

function createSubagentActivityWatchdog(options: {
  abort: (reason?: unknown) => void;
  lifecycle: SubagentLifecycle;
  logger?: Logger;
  request: SubagentRunRequest;
  signal: AbortSignal;
  timeoutMs: number;
}): {
  reportActivity: () => void;
  start: () => void;
  stop: () => void;
} {
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
    return {
      reportActivity: () => {},
      start: () => {},
      stop: () => {},
    };
  }

  let lastActivityAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const stop = () => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const schedule = () => {
    stop();
    if (options.signal.aborted) return;
    timer = setTimeout(() => {
      const idleMs = Date.now() - lastActivityAt;
      const error = createCoreError(
        CoreErrorType.ToolTimeout,
        `Subagent was inactive for ${options.timeoutMs}ms`,
        {
          context: {
            code: AgentErrorCode.CHILD_RUNTIME_FAILED,
            agentId: options.lifecycle.agentId,
            agentType: options.request.agentType,
            idleMs,
            parentToolCallId: options.request.parentToolCallId,
            timeoutMs: options.timeoutMs,
          },
          recoverable: true,
          retryable: true,
        },
      );
      // 根因：所有前台子代理类型共用此看门狗，原日志固定写 "Explore subagent..." 导致 general-purpose 等排障误判。
      options.logger?.warn("Subagent activity watchdog fired", {
        ...traceContextToLogContext(options.lifecycle.runTraceContext),
        agentId: options.lifecycle.agentId,
        agentType: options.request.agentType,
        event: "subagent.activity_timeout",
        idleMs,
        module: "core.subagent",
        parentToolCallId: options.request.parentToolCallId,
        status: "failed",
        timeoutMs: options.timeoutMs,
      });
      options.abort(error);
    }, options.timeoutMs);
  };

  const reportActivity = () => {
    lastActivityAt = Date.now();
    schedule();
  };

  return {
    reportActivity,
    start: reportActivity,
    stop,
  };
}

function guardSubagentPromiseWithAbort<T>(
  promise: Promise<T>,
  request: SubagentRunRequest,
  lifecycle: SubagentLifecycle,
  signal?: AbortSignal,
): Promise<T> {
  if (!signal) return promise;

  // 子运行时或模型适配器在 abort 后可能永不 settle；外层 Agent 必须自己监听
  // 父 signal，否则 `Agent` 工具会一直停在 running，直到用户手动 Stop。
  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const settle = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abortHandler);
      callback();
    };

    const abortHandler = () => {
      if (isCoreError(signal.reason)) {
        settle(() => reject(signal.reason));
        return;
      }
      settle(() =>
        reject(
          createCoreError(
            CoreErrorType.ToolCancelled,
            "Agent was cancelled before the subagent returned findings or background launch completed",
            {
              cause: signal.reason instanceof Error ? signal.reason : undefined,
              context: {
                code: AgentErrorCode.CHILD_RUNTIME_FAILED,
                agentId: lifecycle.agentId,
                agentType: request.agentType,
                parentToolCallId: request.parentToolCallId,
              },
              recoverable: true,
            },
          ),
        ),
      );
    };

    promise.then(
      (completed) => settle(() => resolve(completed)),
      (error: unknown) => settle(() => reject(error)),
    );

    if (signal.aborted) {
      abortHandler();
      return;
    }
    signal.addEventListener("abort", abortHandler, { once: true });
  });
}

function trackBackgroundRunSettlement(
  options: ExploreSubagentPortOptions,
  lifecycle: Pick<SubagentLifecycle, "agentId" | "runTraceContext">,
  work: Promise<void>,
): void {
  const runnerOptions = getExploreSubagentRunnerOptions(options);
  const settlement = work.catch((error: unknown) => {
    // detached background finalizer 的错误必须有明确 owner；否则既会形成 unhandled rejection，
    // 也会让 resume 无法判断旧代次是否已经退出全部副作用路径。
    options.logger?.warn("Subagent background settlement failed", {
      ...traceContextToLogContext(lifecycle.runTraceContext),
      ...subagentFailure(error).failure,
      event: "subagent.background.settlement_failed",
      module: "core.subagent",
      taskId: lifecycle.agentId,
    });
  });
  runnerOptions.backgroundRunSettlements.set(lifecycle.agentId, settlement);
  options.retainBackgroundRunSettlement?.(settlement);
  void settlement.then(() => {
    if (runnerOptions.backgroundRunSettlements.get(lifecycle.agentId) === settlement) {
      runnerOptions.backgroundRunSettlements.delete(lifecycle.agentId);
    }
  });
}

function retainBackgroundPrelaunch(options: ExploreSubagentPortOptions): () => void {
  if (!options.retainBackgroundRunSettlement) return () => undefined;
  let resolvePreparation!: () => void;
  const preparation = new Promise<void>((resolve) => {
    resolvePreparation = resolve;
  });
  let settled = false;
  options.retainBackgroundRunSettlement(preparation);
  return () => {
    if (settled) return;
    settled = true;
    resolvePreparation();
  };
}

async function settleBackgroundRun(
  options: ExploreSubagentPortOptions,
  taskId: string,
): Promise<void> {
  await getExploreSubagentRunnerOptions(options).backgroundRunSettlements.get(taskId);
}

async function mutateSubagentTask<T>(
  options: ExploreSubagentPortOptions,
  taskId: string,
  mutation: () => Promise<T>,
): Promise<T> {
  const mutations = getExploreSubagentRunnerOptions(options).taskMutations;
  const previous = mutations.get(taskId) ?? Promise.resolve();
  const operation = previous.then(mutation);
  const tail = operation.then(
    () => undefined,
    () => undefined,
  );
  mutations.set(taskId, tail);
  try {
    return await operation;
  } finally {
    if (mutations.get(taskId) === tail) mutations.delete(taskId);
  }
}

async function runBackgroundAgent(
  options: ExploreSubagentPortOptions,
  request: SubagentRunRequest,
  lifecycle: SubagentLifecycle,
  registry: RuntimeTaskRegistry,
  runOptions?: SubagentRunOptions,
  executionOptions: SubagentExecutionOptions = {},
  onSettled?: () => void,
): Promise<void> {
  let sessionReady = false;
  try {
    if (isTerminalRuntimeTask(registry.get(lifecycle.agentId) ?? { status: "lost" })) {
      await completeRuntimeTaskFailoverTarget(options, lifecycle);
      return;
    }
    const completed = await runAgentToCompletion(
      options,
      request,
      lifecycle,
      registry,
      runOptions,
      {},
      {
        ...executionOptions,
        onSessionReady: async () => {
          await executionOptions.onSessionReady?.();
          sessionReady = true;
        },
      },
    );
    await finalizeBackgroundCompletion(options, request, lifecycle, registry, completed);
  } catch (error) {
    if (!sessionReady) {
      executionOptions.onSessionStartFailed?.(error);
      return;
    }
    await finalizeBackgroundFailure(options, request, lifecycle, registry, error);
  } finally {
    onSettled?.();
  }
}

interface SubagentExecutionOptions {
  resumeFromStore?: boolean;
  onSessionReady?: () => Promise<void>;
  onSessionStartFailed?: (error: unknown) => void;
}

function createSubagentSessionReadyGate(): {
  promise: Promise<void>;
  reject(error: unknown): void;
  resolve(): void;
} {
  let resolvePromise!: () => void;
  let rejectPromise!: (error: unknown) => void;
  const promise = new Promise<void>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  let settled = false;
  return {
    promise,
    reject: (error) => {
      if (settled) return;
      settled = true;
      rejectPromise(error);
    },
    resolve: () => {
      if (settled) return;
      settled = true;
      resolvePromise();
    },
  };
}

function createMessageSinkRegistration(
  options: ExploreSubagentPortOptions,
  lifecycle: SubagentLifecycle,
  registry: RuntimeTaskRegistry,
): (sink: RuntimeTaskMessageSink) => void {
  return (sink) => {
    registry.update(lifecycle.agentId, (task) => ({
      ...task,
      messageSink: sink,
    }));
    void flushPendingMessages(options, lifecycle, registry, sink);
  };
}

async function flushPendingMessages(
  options: ExploreSubagentPortOptions,
  lifecycle: SubagentLifecycle,
  registry: RuntimeTaskRegistry,
  sink: RuntimeTaskMessageSink,
): Promise<void> {
  const pending = registry.drainMessages(lifecycle.agentId);
  for (let index = 0; index < pending.length; index++) {
    const message = pending[index];
    if (!message) continue;
    try {
      await sink.send(message);
    } catch (error) {
      for (const undelivered of pending.slice(index)) {
        registry.queueMessage(lifecycle.agentId, undelivered);
      }
      options.logger?.warn("Failed to flush pending subagent message", {
        ...traceContextToLogContext(lifecycle.runTraceContext),
        agentId: lifecycle.agentId,
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "subagent.message.flush.failed",
        module: "core.subagent",
        status: "failed",
      });
      return;
    }
  }
}

function createRuntimeTaskSnapshot(input: {
  isBackgrounded: boolean;
  lifecycle: SubagentLifecycle;
  request: SubagentRunRequest;
  startedAt: Date;
  status: RuntimeTaskSnapshot["status"];
}): RuntimeTaskSnapshot {
  return {
    taskId: input.lifecycle.agentId,
    ...(input.request.orchestration
      ? {
          orchestration: input.request.orchestration,
          orchestrationProfileId: input.lifecycle.profile.agentStateId,
        }
      : {}),
    lifecycleId: input.lifecycle.runTraceContext.spanId,
    agentId: input.lifecycle.agentId,
    agentType: input.request.agentType,
    childSessionId: input.lifecycle.childSessionId,
    description: input.request.description,
    isBackgrounded: input.isBackgrounded,
    outputFile: input.lifecycle.outputFile,
    parentToolCallId: input.request.parentToolCallId,
    parentSessionId: input.request.sessionId,
    prompt: input.request.prompt,
    startedAt: input.startedAt,
    status: input.status,
    taskType: "local_agent",
    traceContext: input.lifecycle.runTraceContext,
    type: "local_agent",
    turnId: input.request.turnId,
    ...(input.request.waveId || input.request.turnId
      ? { waveId: input.request.waveId ?? `turn:${input.request.turnId}` }
      : {}),
    ...(input.request.writablePaths ? { writablePaths: input.request.writablePaths } : {}),
  };
}

function assertNoWritableScopeConflict(
  registry: RuntimeTaskRegistry,
  request: SubagentRunRequest,
): void {
  const conflict = findWritableScopeConflict({
    registry,
    branchGeneration: registry.getActiveBranchGeneration?.(),
    candidatePaths: request.writablePaths,
    workspaceRoot: request.workspaceRoot,
  });
  if (!conflict) return;
  throw createCoreError(
    CoreErrorType.ToolExecutionFailed,
    `Write scope conflict: "${conflict.candidatePath}" overlaps active subagent ${conflict.conflictingAgentId} ("${conflict.conflictingDescription}") holding "${conflict.heldPath}". Split writable_paths into disjoint paths or wait for that subagent to finish.`,
    {
      context: {
        code: AgentErrorCode.WRITE_SCOPE_CONFLICT,
        conflictingAgentId: conflict.conflictingAgentId,
        candidatePath: conflict.candidatePath,
        heldPath: conflict.heldPath,
        parentToolCallId: request.parentToolCallId,
      },
      recoverable: true,
    },
  );
}

function isRuntimeTaskExecutionCurrent(
  task: RuntimeTaskSnapshot | undefined,
  lifecycle: Pick<SubagentLifecycle, "agentId" | "runTraceContext">,
): task is RuntimeTaskSnapshot {
  if (!task || task.taskId !== lifecycle.agentId) return false;
  const taskSpanId = task.traceContext?.spanId;
  const lifecycleSpanId = lifecycle.runTraceContext.spanId;
  return taskSpanId !== undefined && taskSpanId === lifecycleSpanId;
}

function isSameRuntimeTaskExecution(
  current: RuntimeTaskSnapshot | undefined,
  expected: RuntimeTaskSnapshot,
): current is RuntimeTaskSnapshot {
  const expectedSpanId = expected.traceContext?.spanId;
  return (
    current?.taskId === expected.taskId &&
    expectedSpanId !== undefined &&
    current.traceContext?.spanId === expectedSpanId
  );
}

function removeRuntimeTaskExecutionIfNonterminal(
  registry: RuntimeTaskRegistry,
  lifecycle: Pick<SubagentLifecycle, "agentId" | "runTraceContext">,
): void {
  const current = registry.get(lifecycle.agentId);
  if (isRuntimeTaskExecutionCurrent(current, lifecycle) && !isTerminalRuntimeTask(current)) {
    registry.remove(lifecycle.agentId);
  }
}

function restorePreviousTaskIfCurrentExecutionNonterminal(
  registry: RuntimeTaskRegistry,
  lifecycle: Pick<SubagentLifecycle, "agentId" | "runTraceContext">,
  previousTask: RuntimeTaskSnapshot,
): void {
  const current = registry.get(lifecycle.agentId);
  if (isRuntimeTaskExecutionCurrent(current, lifecycle) && !isTerminalRuntimeTask(current)) {
    registry.register(previousTask);
  }
}

function commitRuntimeTaskTerminal(
  registry: RuntimeTaskRegistry,
  lifecycle: Pick<SubagentLifecycle, "agentId" | "runTraceContext">,
  commit: (current: RuntimeTaskSnapshot) => RuntimeTaskSnapshot,
): RuntimeTaskSnapshot | undefined {
  let committed = false;
  const task = registry.update(lifecycle.agentId, (current) => {
    // artifact IO 期间 stop/resume 都可能推进 registry；终态提交必须按 execution span CAS。
    // CAS 失败后旧 finalizer 直接退出，不能再写 notification、cleanup 或 completed/failed 事件。
    if (!isRuntimeTaskExecutionCurrent(current, lifecycle) || isTerminalRuntimeTask(current)) {
      return current;
    }
    committed = true;
    return commit(current);
  });
  return committed ? task : undefined;
}

function withoutRuntimeMessageState(task: RuntimeTaskSnapshot): RuntimeTaskSnapshot {
  const { messageSink: _messageSink, pendingMessages: _pendingMessages, ...snapshot } = task;
  return snapshot;
}

function createAgentBackgroundedOutput(
  request: SubagentRunRequest,
  lifecycle: SubagentLifecycle,
): AgentBackgroundedOutput {
  return {
    status: "async_launched",
    isAsync: true,
    agentId: lifecycle.agentId,
    agentType: request.agentType,
    description: request.description,
    prompt: request.prompt,
    childSessionId: lifecycle.childSessionId,
    backgroundTaskId: lifecycle.agentId,
    outputFile: lifecycle.outputFile,
    canReadOutputFile: request.callerCanReadOutputFile === true,
  };
}

async function finalizeBackgroundCompletion(
  options: ExploreSubagentPortOptions,
  request: SubagentRunRequest,
  lifecycle: SubagentLifecycle,
  registry: RuntimeTaskRegistry,
  completed: { output: AgentCompletedOutput },
): Promise<void> {
  const current = registry.get(lifecycle.agentId);
  if (current && isTerminalRuntimeTask(current)) return;

  await writeCompletedAgentArtifacts(lifecycle, request, completed.output);
  const notification = formatLocalAgentTaskNotification({
    agentId: completed.output.agentId,
    agentType: completed.output.agentType,
    description: completed.output.description,
    outputFile: lifecycle.outputFile,
    parentToolCallId: String(request.parentToolCallId),
    result: completed.output.content.map((block) => block.text).join("\n\n"),
    status: "completed",
    totalDurationMs: completed.output.totalDurationMs,
    totalTokens: completed.output.totalTokens,
    totalToolUseCount: completed.output.totalToolUseCount,
    usage: completed.output.usage,
    observedFiles: completed.output.observedFiles,
  });
  const completedAt = new Date();
  const task = commitRuntimeTaskTerminal(registry, lifecycle, (current) => ({
    ...withoutRuntimeMessageState(current),
    status: "completed",
    completedAt,
    output: completed.output,
    usage: {
      durationMs: completed.output.totalDurationMs,
      modelUsage: completed.output.usage,
      toolUseCount: completed.output.totalToolUseCount,
      totalTokens: completed.output.totalTokens,
    },
  }));
  if (!task) return;
  await completeRuntimeTaskFailoverTarget(options, lifecycle);
  const resultEnqueued = enqueueBackgroundNotification(
    options,
    registry,
    lifecycle.agentId,
    notification,
    lifecycle.runTraceContext,
  );
  await emitBackgroundTaskCompletedEvent(
    options,
    request,
    lifecycle.runTraceContext,
    task,
    resultEnqueued,
  );

  await emitSubagentEvent(
    options,
    SessionEventType.SubagentStopped,
    request,
    lifecycle.runTraceContext,
    {
      agentId: lifecycle.agentId,
      agentType: request.agentType,
      background: true,
      childSessionId: lifecycle.childSessionId,
      parentToolCallId: request.parentToolCallId,
      status: "completed",
      outputFile: lifecycle.outputFile,
      totalDurationMs: completed.output.totalDurationMs,
      totalToolUseCount: completed.output.totalToolUseCount,
      totalTokens: completed.output.totalTokens,
    },
  );

  options.logger?.info("Subagent background task completed", {
    ...traceContextToLogContext(lifecycle.runTraceContext),
    agentId: lifecycle.agentId,
    durationMs: completed.output.totalDurationMs,
    event: "subagent.background.completed",
    module: "core.subagent",
    status: "completed",
    totalToolUseCount: completed.output.totalToolUseCount,
    totalTokens: completed.output.totalTokens,
  });
}

async function finalizeBackgroundFailure(
  options: ExploreSubagentPortOptions,
  request: SubagentRunRequest,
  lifecycle: SubagentLifecycle,
  registry: RuntimeTaskRegistry,
  error: unknown,
): Promise<void> {
  const current = registry.get(lifecycle.agentId);
  if (current && isTerminalRuntimeTask(current)) return;

  // background runner 收到的通常是 Turn failure wrapper，直接读 message
  // 会把 provider 的 429 原文替换成通用的 “Turn execution failed”；这里只选择
  // wrapper 下的根因 message，不压缩空白或截断 provider 原文。
  const { errorMessage, failure } = subagentFailure(error);
  const completedAt = new Date();
  const totalDurationMs = Date.now() - lifecycle.startedAt;
  await writeFailedAgentArtifacts(lifecycle, request, errorMessage);
  const notification = formatLocalAgentTaskNotification({
    agentId: lifecycle.agentId,
    agentType: request.agentType,
    description: request.description,
    error: errorMessage,
    outputFile: lifecycle.outputFile,
    parentToolCallId: String(request.parentToolCallId),
    status: "failed",
    totalDurationMs,
  });
  const task = commitRuntimeTaskTerminal(registry, lifecycle, (current) => ({
    ...withoutRuntimeMessageState(current),
    status: "failed",
    completedAt,
    error: errorMessage,
    usage: {
      durationMs: totalDurationMs,
    },
  }));
  if (!task) return;
  await completeRuntimeTaskFailoverTarget(options, lifecycle);
  const resultEnqueued = enqueueBackgroundNotification(
    options,
    registry,
    lifecycle.agentId,
    notification,
    lifecycle.runTraceContext,
  );
  await emitBackgroundTaskCompletedEvent(
    options,
    request,
    lifecycle.runTraceContext,
    task,
    resultEnqueued,
  );

  await emitSubagentEvent(
    options,
    SessionEventType.SubagentStopped,
    request,
    lifecycle.runTraceContext,
    {
      agentId: lifecycle.agentId,
      agentType: request.agentType,
      background: true,
      childSessionId: lifecycle.childSessionId,
      parentToolCallId: request.parentToolCallId,
      status: "failed",
      outputFile: lifecycle.outputFile,
      totalDurationMs,
      summaryText: failure.reason,
      error: errorMessage,
    },
  );

  options.logger?.warn("Subagent background task failed", {
    ...traceContextToLogContext(lifecycle.runTraceContext),
    agentId: lifecycle.agentId,
    childSessionId: lifecycle.childSessionId,
    parentToolCallId: request.parentToolCallId,
    ...failure,
    event: "subagent.background.failed",
    module: "core.subagent",
    status: "failed",
  });
}

interface StoppedAgentTask {
  task: RuntimeTaskSnapshot;
  totalDurationMs: number;
  traceContext: TraceContext;
}

const BACKGROUND_AGENT_STOPPED_STATE = {
  backgroundEventStatus: "cancelled",
  message: "Background agent task stopped.",
  notificationStatus: "stopped",
  registryStatus: "killed",
  subagentEventStatus: "stopped",
} as const;

function createStoppedTask(
  registry: RuntimeTaskRegistry,
  task: RuntimeTaskSnapshot,
): StoppedAgentTask | undefined {
  const current = registry.get(task.taskId);
  if (!current || isTerminalRuntimeTask(current)) return undefined;

  const completedAt = new Date();
  const totalDurationMs = Math.max(0, completedAt.getTime() - current.startedAt.getTime());
  const stopped: RuntimeTaskSnapshot = {
    ...withoutRuntimeMessageState(current),
    status: BACKGROUND_AGENT_STOPPED_STATE.registryStatus,
    completedAt,
    error:
      current.orchestration && !current.isBackgrounded
        ? "Assigned agent task stopped."
        : BACKGROUND_AGENT_STOPPED_STATE.message,
    usage: {
      durationMs: totalDurationMs,
    },
  };

  const traceContext = traceContextFromRuntimeTask(stopped);
  return { task: stopped, totalDurationMs, traceContext };
}

async function finalizeStopped(
  options: ExploreSubagentPortOptions,
  registry: RuntimeTaskRegistry,
  stopped: StoppedAgentTask,
  onCommitted: () => void,
  foregroundRun?: Promise<void>,
): Promise<RuntimeTaskSnapshot | undefined> {
  const foreground = stopped.task.orchestration && !stopped.task.isBackgrounded;
  if (!foreground) await writeStoppedAgentArtifacts(stopped.task);
  const lifecycle = { agentId: stopped.task.taskId, runTraceContext: stopped.traceContext };
  const committed = commitRuntimeTaskTerminal(registry, lifecycle, (current) => ({
    ...stopped.task,
    notified: current.notified,
  }));
  // provider finalizer 与 stop 竞争同一个 execution 终态；CAS 输的一方不能再 abort、
  // 通知或 release，否则会重复终态事件，甚至误伤同 taskId 后续代次的 controller。
  if (!committed) return registry.get(stopped.task.taskId);
  onCommitted();
  if (foreground) {
    // 编排工具仍由主轮等待，单独发后台完成通知会另起一轮。先取消，再等前台写入退出，
    // 避免成功产物反盖停止状态；不等待可能无响应的底层模型。
    await foregroundRun;
    try {
      await writeStoppedAgentArtifacts(committed);
    } finally {
      await completeRuntimeTaskFailoverTarget(options, lifecycle);
      await emitRuntimeTaskSubagentStoppedEvent(
        options,
        committed,
        stopped.traceContext,
        stopped.totalDurationMs,
      );
    }
    return committed;
  }
  const notification = formatLocalAgentTaskNotification({
    agentId: stopped.task.agentId,
    agentType: stopped.task.agentType,
    description: stopped.task.description,
    outputFile: stopped.task.outputFile ?? "",
    parentToolCallId: String(stopped.task.parentToolCallId ?? stopped.task.taskId),
    status: BACKGROUND_AGENT_STOPPED_STATE.notificationStatus,
    totalDurationMs: stopped.totalDurationMs,
  });
  const enqueued = enqueueBackgroundNotification(
    options,
    registry,
    stopped.task.taskId,
    notification,
    stopped.traceContext,
  );
  await completeRuntimeTaskFailoverTarget(options, lifecycle);
  if (!enqueued) {
    // registry 终态与 provider execution 已经收口，通知失败不能回滚成一个无人执行的 running task。
    throw new Error(
      `Background agent task stopped notification was not enqueued: ${stopped.task.taskId}`,
    );
  }

  await emitRuntimeTaskBackgroundCompletedEvent(options, committed, stopped.traceContext);
  await emitRuntimeTaskSubagentStoppedEvent(
    options,
    committed,
    stopped.traceContext,
    stopped.totalDurationMs,
  );
  options.logger?.info("Subagent background task stopped", {
    ...traceContextToLogContext(stopped.traceContext),
    agentId: stopped.task.agentId,
    event: "subagent.background.stopped",
    module: "core.subagent",
    status: BACKGROUND_AGENT_STOPPED_STATE.backgroundEventStatus,
  });
  return committed;
}

async function emitBackgroundTaskCompletedEvent(
  options: ExploreSubagentPortOptions,
  request: SubagentRunRequest,
  traceContext: TraceContext,
  task: RuntimeTaskSnapshot,
  resultEnqueued: boolean,
): Promise<void> {
  if (!isTerminalRuntimeTask(task)) return;
  await emitSubagentEvent(
    options,
    SessionEventType.BackgroundTaskCompleted,
    request,
    traceContext,
    {
      taskId: task.taskId,
      lifecycleId: task.lifecycleId,
      // 子代理失败也能唤醒父轮。只凭终态无法区分等待汇总和父队列缺席。
      resultEnqueued,
      toolCallId: String(request.parentToolCallId),
      toolName: "Agent",
      taskKind: "subagent",
      childSessionId: task.childSessionId,
      cancellable: false,
      description: task.description,
      status: task.status,
      startedAt: task.startedAt,
      completedAt: task.completedAt ?? new Date(),
      outputPath: task.outputFile,
      terminalId: task.taskId,
    },
  );
}

async function emitRuntimeTaskBackgroundCompletedEvent(
  options: ExploreSubagentPortOptions,
  task: RuntimeTaskSnapshot,
  traceContext: TraceContext,
): Promise<void> {
  if (!task.parentSessionId) return;
  const event = createSessionEvent(
    SessionEventType.BackgroundTaskCompleted,
    task.parentSessionId,
    {
      taskId: task.taskId,
      lifecycleId: task.lifecycleId,
      resultEnqueued: true,
      toolCallId: String(task.parentToolCallId ?? task.taskId),
      toolName: "Agent",
      taskKind: "subagent",
      childSessionId: task.childSessionId,
      cancellable: false,
      description: task.description,
      status: BACKGROUND_AGENT_STOPPED_STATE.backgroundEventStatus,
      startedAt: task.startedAt,
      completedAt: task.completedAt ?? new Date(),
      outputPath: task.outputFile,
      terminalId: task.taskId,
    },
    {
      turnId: task.turnId,
      traceId: traceContext.traceId,
    },
  );
  await options.emitParentEvent(event, traceContext);
}

async function emitRuntimeTaskSubagentStoppedEvent(
  options: ExploreSubagentPortOptions,
  task: RuntimeTaskSnapshot,
  traceContext: TraceContext,
  totalDurationMs: number,
): Promise<void> {
  if (!task.parentSessionId) return;
  const event = createSessionEvent(
    SessionEventType.SubagentStopped,
    task.parentSessionId,
    {
      agentId: task.agentId,
      agentType: task.agentType,
      background: !task.orchestration || task.isBackgrounded === true,
      childSessionId: task.childSessionId,
      parentToolCallId: task.parentToolCallId,
      status: BACKGROUND_AGENT_STOPPED_STATE.subagentEventStatus,
      outputFile: task.outputFile,
      totalDurationMs,
      error: task.error,
    },
    {
      turnId: task.turnId,
      traceId: traceContext.traceId,
    },
  );
  await options.emitParentEvent(event, traceContext);
}

function enqueueBackgroundNotification(
  options: ExploreSubagentPortOptions,
  registry: RuntimeTaskRegistry,
  taskId: string,
  message: string,
  traceContext: TraceContext,
): boolean {
  if (!options.enqueueParentTaskNotification) {
    options.logger?.warn("Skipped subagent background notification without parent queue", {
      ...traceContextToLogContext(traceContext),
      event: "subagent.background.notification.skipped",
      module: "core.subagent",
      taskId,
    });
    return false;
  }

  const task = registry.get(taskId);
  if (
    !task ||
    task.notified ||
    !isRuntimeTaskExecutionCurrent(task, { agentId: taskId, runTraceContext: traceContext })
  ) {
    options.logger?.debug("Skipped duplicate subagent background notification", {
      ...traceContextToLogContext(traceContext),
      event: "subagent.background.notification.duplicate",
      module: "core.subagent",
      reason: !task ? "task_missing" : task.notified ? "already_notified" : "stale_execution",
      taskId,
    });
    return false;
  }

  try {
    options.enqueueParentTaskNotification({
      originMeta: {
        backgroundSource: "subagent",
        title: task.description.trim() || taskId,
        workId: taskId,
      },
      taskId,
      text: message,
      traceContext,
    });
  } catch (error) {
    options.logger?.warn("Failed to enqueue subagent background notification", {
      ...traceContextToLogContext(traceContext),
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "subagent.background.notification.failed",
      module: "core.subagent",
      taskId,
    });
    return false;
  }

  registry.update(taskId, (current) =>
    current.notified
      ? current
      : {
          ...current,
          notified: true,
        },
  );
  options.logger?.info?.("Subagent background notification enqueued", {
    ...traceContextToLogContext(traceContext),
    event: "subagent.background.notification.enqueued",
    module: "core.subagent",
    taskId,
  });
  return true;
}

function traceContextFromRuntimeTask(task: RuntimeTaskSnapshot): TraceContext {
  return (
    task.traceContext ?? {
      traceId: createTraceId(),
      spanId: `span_${task.taskId}`,
      sessionId: task.parentSessionId,
      turnId: task.turnId,
    }
  );
}

async function completeRuntimeTaskFailoverTarget(
  options: ExploreSubagentPortOptions,
  lifecycle: Pick<SubagentLifecycle, "agentId" | "runTraceContext">,
): Promise<void> {
  await getRuntimeTaskTerminalCleanupOwner(options).complete(lifecycle);
}

const RUNTIME_TASK_TERMINAL_CLEANUP_RETRY_DELAY_MS = 1_000;

interface RuntimeTaskTerminalCleanupEntry {
  attempt: number;
  completion: Promise<void>;
  generationId: string;
  resolveCompletion(): void;
  retryScheduled: boolean;
  running: boolean;
  settled: boolean;
  taskId: string;
  traceContext: TraceContext;
}

export function createRuntimeTaskTerminalCleanupOwner(
  options: ExploreSubagentPortOptions,
): RuntimeTaskTerminalCleanupOwner {
  const config = options.runtimeTaskTerminalCleanup;
  if (!config) {
    return {
      complete: async () => undefined,
      settleTask: async () => undefined,
    };
  }
  if (typeof config.release !== "function" || typeof config.retain !== "function") {
    throw new Error("Runtime task terminal cleanup release requires a retaining cleanup owner.");
  }

  const pendingByTaskId = new Map<string, RuntimeTaskTerminalCleanupEntry>();
  // taskId 可通过 SendMessage resume 复用；必须记住端口生命周期内所有已完成代次。
  // 只记“最后一代”会让旧 terminal 在新代完成后再次 release，误删新 registration。
  const completedGenerations = new Set<string>();

  const runCleanup = async (entry: RuntimeTaskTerminalCleanupEntry): Promise<void> => {
    if (entry.running || entry.settled) return;
    entry.running = true;
    entry.attempt += 1;
    try {
      await config.release(entry.taskId, entry.traceContext);
    } catch (error) {
      entry.running = false;
      // registry 终态已经提交，不能让一次 policy append 失败把任务改写成 failed。
      // 句柄留在唯一 owner 中并由父 Runtime residency 持有，直到幂等 release 成功。
      options.logger?.warn("Execution failover task target cleanup failed; retry scheduled", {
        ...traceContextToLogContext(entry.traceContext),
        attempt: entry.attempt,
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "model.failover.task_target_cleanup_retry_scheduled",
        module: "core.subagent",
        taskId: entry.taskId,
      });
      if (!entry.retryScheduled) {
        entry.retryScheduled = true;
        const retry = (): void => {
          entry.retryScheduled = false;
          void runCleanup(entry);
        };
        try {
          (config.scheduleRetry ?? scheduleRuntimeTaskTerminalCleanupRetry)(
            retry,
            RUNTIME_TASK_TERMINAL_CLEANUP_RETRY_DELAY_MS,
          );
        } catch (scheduleError) {
          options.logger?.warn("Execution failover cleanup retry scheduler failed", {
            ...traceContextToLogContext(entry.traceContext),
            errorMessage:
              scheduleError instanceof Error ? scheduleError.message : String(scheduleError),
            event: "model.failover.task_target_cleanup_retry_scheduler_failed",
            module: "core.subagent",
            taskId: entry.taskId,
          });
          scheduleRuntimeTaskTerminalCleanupRetry(
            retry,
            RUNTIME_TASK_TERMINAL_CLEANUP_RETRY_DELAY_MS,
          );
        }
      }
      return;
    }

    entry.running = false;
    entry.settled = true;
    if (pendingByTaskId.get(entry.taskId) === entry) {
      pendingByTaskId.delete(entry.taskId);
    }
    completedGenerations.add(entry.generationId);
    entry.resolveCompletion();
  };

  const complete: RuntimeTaskTerminalCleanupOwner["complete"] = async (lifecycle) => {
    const generationId = runtimeTaskTerminalCleanupGeneration(lifecycle);
    if (completedGenerations.has(generationId)) return;

    const pending = pendingByTaskId.get(lifecycle.agentId);
    if (pending) {
      if (pending.generationId === generationId) return;
      await pending.completion;
      return complete(lifecycle);
    }

    let resolveCompletion!: () => void;
    const completion = new Promise<void>((resolve) => {
      resolveCompletion = resolve;
    });
    const entry: RuntimeTaskTerminalCleanupEntry = {
      attempt: 0,
      completion,
      generationId,
      resolveCompletion,
      retryScheduled: false,
      running: false,
      settled: false,
      taskId: lifecycle.agentId,
      traceContext: lifecycle.runTraceContext,
    };
    pendingByTaskId.set(entry.taskId, entry);
    try {
      // retain 必须在 release 的第一个 await 之前同步发生，避免 session pool 在失败窗口关闭 Runtime。
      config.retain(completion);
    } catch (error) {
      pendingByTaskId.delete(entry.taskId);
      throw error;
    }
    await runCleanup(entry);
  };

  return {
    complete,
    settleTask: async (taskId) => pendingByTaskId.get(taskId)?.completion,
  };
}

function getRuntimeTaskTerminalCleanupOwner(
  options: ExploreSubagentPortOptions,
): RuntimeTaskTerminalCleanupOwner {
  const owner = getExploreSubagentRunnerOptions(options).terminalCleanupOwner;
  if (!owner) {
    throw new Error("Runtime task terminal cleanup owner was not initialized.");
  }
  return owner;
}

function getExploreSubagentRunnerOptions(
  options: ExploreSubagentPortOptions,
): ExploreSubagentRunnerOptions {
  const runnerOptions = options as Partial<ExploreSubagentRunnerOptions>;
  if (!runnerOptions.backgroundRunSettlements || !runnerOptions.taskMutations) {
    throw new Error("Explore subagent runner state was not initialized.");
  }
  return runnerOptions as ExploreSubagentRunnerOptions;
}

function assertSubagentRunAdmission(options: ExploreSubagentPortOptions): void {
  if (options.acceptRun?.() !== false) return;
  // shutdown 后再启动 child 会落在 store durable drain 观察为空之后，形成无人持有的写入路径。
  throw new Error("Runtime is shutting down; subagent admission is closed.");
}

function runtimeTaskTerminalCleanupGeneration(
  lifecycle: Pick<SubagentLifecycle, "agentId" | "runTraceContext">,
): string {
  const context = lifecycle.runTraceContext;
  return `${lifecycle.agentId}:${context.spanId ?? `${context.traceId}:${context.turnId ?? ""}`}`;
}

function scheduleRuntimeTaskTerminalCleanupRetry(retry: () => void, delayMs: number): void {
  // cleanup 是 durable policy/eligibility 收口；成功前 timer 必须保活，不能随进程空闲退出。
  setTimeout(retry, delayMs);
}

async function emitSubagentEvent(
  options: ExploreSubagentPortOptions,
  type: SessionEventType,
  request: SubagentRunRequest,
  traceContext: TraceContext,
  payload: Record<string, unknown>,
): Promise<void> {
  const event = createSessionEvent(type, request.sessionId, payload, {
    turnId: request.turnId,
    traceId: traceContext.traceId,
  });
  await options.emitParentEvent(event, traceContext);
}

async function writeCompletedAgentArtifacts(
  lifecycle: SubagentLifecycle,
  request: SubagentRunRequest,
  output: AgentCompletedOutput,
): Promise<void> {
  const text = output.content.map((block) => block.text).join("\n\n");
  await writeAgentOutputFiles(lifecycle, text);
  // 子 agent 事件已由 session event store 持久化，不再重复写入 transcript sidecar。
  await writeAgentMetadataFile(lifecycle, request, "completed", {
    completedAt: new Date().toISOString(),
    totalDurationMs: output.totalDurationMs,
    totalTokens: output.totalTokens,
    totalToolUseCount: output.totalToolUseCount,
    usage: output.usage,
  });
}

async function writeFailedAgentArtifacts(
  lifecycle: SubagentLifecycle,
  request: SubagentRunRequest,
  errorMessage: string,
): Promise<void> {
  await writeAgentOutputFiles(lifecycle, errorMessage);
  await writeAgentMetadataFile(lifecycle, request, "failed", {
    completedAt: new Date().toISOString(),
    error: errorMessage,
  });
}

async function writeStoppedAgentArtifacts(task: RuntimeTaskSnapshot): Promise<void> {
  if (!task.outputFile) return;
  const outputDir = dirname(task.outputFile);
  const content = `${task.error ?? BACKGROUND_AGENT_STOPPED_STATE.message}\n`;
  await writeTextFile(task.outputFile, content);
  await writeTextFile(join(outputDir, "task.output"), content);
  await writeTextFile(
    join(outputDir, "metadata.json"),
    `${JSON.stringify(
      {
        agentId: task.agentId,
        childSessionId: task.childSessionId,
        completedAt: new Date().toISOString(),
        description: task.description,
        outputFile: task.outputFile,
        parentSessionId: task.parentSessionId,
        parentToolUseId: task.parentToolCallId,
        profileId: task.agentType,
        prompt: task.prompt,
        status: BACKGROUND_AGENT_STOPPED_STATE.subagentEventStatus,
        taskOutputFile: join(outputDir, "task.output"),
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  );
}

async function writeAgentOutputFiles(
  lifecycle: Pick<SubagentLifecycle, "outputFile" | "taskOutputFile">,
  content: string,
): Promise<void> {
  await writeTextFile(lifecycle.outputFile, content);
  await writeTextFile(lifecycle.taskOutputFile, content);
}

async function writeAgentMetadataFile(
  lifecycle: SubagentLifecycle,
  request: SubagentRunRequest,
  status: "running" | "completed" | "failed" | "stopped",
  extra: Record<string, unknown> = {},
): Promise<void> {
  await writeTextFile(
    lifecycle.metadataFile,
    `${JSON.stringify(
      {
        agentId: lifecycle.agentId,
        childSessionId: lifecycle.childSessionId,
        createdAt: new Date(lifecycle.startedAt).toISOString(),
        cwd: request.workingDirectory,
        description: request.description,
        metadataFile: lifecycle.metadataFile,
        outputFile: lifecycle.outputFile,
        parentSessionId: request.sessionId,
        parentToolUseId: request.parentToolCallId,
        profileId: request.agentType,
        profileSnapshot: lifecycle.profile,
        prompt: request.prompt,
        status,
        taskOutputFile: lifecycle.taskOutputFile,
        updatedAt: new Date().toISOString(),
        workspaceRoot: request.workspaceRoot,
        ...extra,
      },
      null,
      2,
    )}\n`,
  );
}

function resolveAllowedTools(
  profile: AgentProfile,
  options: ExploreSubagentPortOptions,
): readonly string[] {
  const profileTools = isBuiltInExploreAgentProfile(profile)
    ? (options.getAllowedTools?.(profile) ?? EXPLORE_AGENT_ALLOWED_TOOLS)
    : profile.tools;
  const baseTools = [...(profileTools ?? [])];
  const disallowed = new Set(profile.disallowedTools ?? []);
  if (profile.skills && profile.skills.length > 0 && !disallowed.has("Skill"))
    baseTools.push("Skill");
  return filterSubagentChildToolNames(baseTools, profile.disallowedTools);
}

async function writeTextFile(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, "utf8");
}

function spawnedModel(selection?: AgentProfile["modelSelection"]) {
  return selection ? `${selection.providerId}/${selection.modelId}` : undefined;
}
