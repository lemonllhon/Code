import assert from "node:assert/strict";
import test from "node:test";
import {
  CoreErrorType,
  createCoreError,
  type SessionEvent,
  type TraceContext,
  type TraceId,
} from "@lcode/contracts";
import {
  createRuntimeCommandQueue,
  type RuntimeCommandId,
  type SubagentMessageRuntimeCommand,
  type TaskNotificationRuntimeCommand,
} from "../command-queue.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { ExecuteTurnOptions } from "../types.js";
import { runRuntimeCommand, runTaskNotificationBatch } from "./runtime-command-execution.js";
import {
  BACKGROUND_TURN_CONFLICT_RETRY_DELAYS_MS,
  BACKGROUND_TURN_TRANSIENT_RETRY_DELAYS_MS,
  classifyBackgroundTurnRetry,
} from "./runtime-command-retry.js";

const traceContext = {
  traceId: "trace_bg_retry" as TraceId,
} as TraceContext;

function createNotificationCommand(id = "notif-1"): TaskNotificationRuntimeCommand {
  return {
    branchGeneration: 1,
    createdAt: new Date(),
    id: id as RuntimeCommandId,
    mode: "task-notification",
    originMeta: {
      backgroundSource: "workflow",
      title: "Workflow escalation",
      workId: "run_1",
    },
    priority: "next",
    source: "background_task",
    taskId: "run_1",
    taskLifecycleId: "life_1",
    text: "<task-notification>escalate question</task-notification>",
    traceContext,
  };
}

function createSubagentCommand(id = "sub-1"): SubagentMessageRuntimeCommand {
  return {
    agentId: "agent-1",
    agentType: "Explore",
    branchGeneration: 1,
    childSessionId: "child-1",
    childToolCallId: "tool-1",
    createdAt: new Date(),
    id: id as RuntimeCommandId,
    messageLength: 20,
    mode: "subagent-message",
    priority: "next",
    responseId: "resp-1",
    source: "subagent_message",
    summary: "done",
    text: "<subagent-message>done</subagent-message>",
    traceContext,
  };
}

function createRuntimeHarness(options: {
  executeTurnCommand: (input: string, opts?: ExecuteTurnOptions) => Promise<void>;
  historyEntries?: Array<{ kind?: string; message: Record<string, unknown> }>;
}) {
  const queue = createRuntimeCommandQueue();
  const persistedNotices: string[] = [];
  const addedUserMessages: string[] = [];
  const appendedEvents: SessionEvent[] = [];
  const logEvents: string[] = [];
  const history = options.historyEntries ?? [];
  const runtime = {
    activeForegroundExecution: undefined,
    branchGeneration: 1,
    config: { taskType: "interactive" },
    shuttingDown: false,
    runtimeCommandQueue: queue,
    runtimeTaskRegistry: { get: () => undefined },
    backgroundTaskNotificationsSealed: false,
    executionFailoverPolicyPort: {
      complete: async () => {},
      retain: async () => {},
    },
    pendingSessionStoreDependentCloseWork: new Set(),
    trackResidencyBlockingWork: <T>(work: Promise<T>) => work,
    ensureContextInitialized: async () => {},
    persistSyntheticUserNoticeForSession: async (input: { messageID: string }) => {
      persistedNotices.push(input.messageID);
    },
    messageHistory: {
      addUser: (text: string) => {
        addedUserMessages.push(text);
        history.push({ message: { role: "user", content: text } });
      },
      borrowReadOnlyRuntimeEntries: () => history,
    },
    createEvent: (type: SessionEvent["type"], payload: unknown) => ({ type, payload }),
    appendEvent: async (event: SessionEvent) => {
      appendedEvents.push(event);
    },
    executeTurnCommand: async (
      input: string,
      _attachments: unknown,
      turnOpts?: ExecuteTurnOptions,
    ) => {
      await options.executeTurnCommand(input, turnOpts);
      return {};
    },
    logger: {
      debug: (_msg: string, ctx?: { event?: string }) => {
        if (ctx?.event) logEvents.push(ctx.event);
      },
      info: (_msg: string, ctx?: { event?: string }) => {
        if (ctx?.event) logEvents.push(ctx.event);
      },
      warn: (_msg: string, ctx?: { event?: string }) => {
        if (ctx?.event) logEvents.push(ctx.event);
      },
    },
  } as unknown as AgentRuntimeInternal;

  return {
    addedUserMessages,
    appendedEvents,
    history,
    logEvents,
    persistedNotices,
    queue,
    runtime,
  };
}

test("classifyBackgroundTurnRetry separates transient, 409 conflict, and terminal failures strictly by structure", () => {
  assert.equal(
    classifyBackgroundTurnRetry(
      createCoreError(CoreErrorType.ModelError, "502", {
        context: { reason: "server_error", statusCode: 502 },
        recoverable: true,
      }),
    ),
    "transient",
  );
  assert.equal(
    classifyBackgroundTurnRetry(
      createCoreError(CoreErrorType.ModelError, "conflict", {
        context: { providerErrorCode: "continuation_conflict", statusCode: 409 },
        recoverable: false,
      }),
    ),
    "conflict",
  );
  assert.equal(
    classifyBackgroundTurnRetry(
      createCoreError(CoreErrorType.ModelError, "quota", {
        context: { reason: "rate_limited", retryable: false, statusCode: 429 },
        recoverable: false,
      }),
    ),
    "none",
  );
  assert.equal(
    classifyBackgroundTurnRetry(
      createCoreError(CoreErrorType.ModelError, "auth", {
        context: { reason: "auth_failed", statusCode: 401 },
        recoverable: false,
      }),
    ),
    "none",
  );
  assert.equal(
    classifyBackgroundTurnRetry(
      createCoreError(CoreErrorType.TurnCancelled, "cancelled", { recoverable: true }),
    ),
    "none",
  );
});

test("background notifications never replay ticket failures or unrelated conflicts", async () => {
  for (const routing of [
    { code: "attempt-already-dispatched" },
    { code: "attempt-expired", dispatch: "unsent" },
    { code: "dispatch-uncertain", dispatch: "uncertain" },
    undefined,
  ]) {
    let attempts = 0;
    const harness = createRuntimeHarness({
      executeTurnCommand: async () => {
        attempts++;
        throw createCoreError(CoreErrorType.ModelError, "fixture", {
          context: { statusCode: 409, routing, retryable: false },
          recoverable: false,
        });
      },
    });
    await runTaskNotificationBatch.call(
      harness.runtime,
      [createNotificationCommand()],
      async () => {},
    );
    assert.equal(attempts, 1);
    assert.ok(!harness.logEvents.includes("background_task.notification.retry_scheduled"));
    assert.equal(
      classifyBackgroundTurnRetry({
        reason: "network_error",
        cause: { context: { routing, statusCode: routing ? 503 : 409 } },
      }),
      "none",
    );
  }
});

test("runTaskNotificationBatch retries 409 conflict without duplicating persisted notification or consumed events", async () => {
  let attempts = 0;
  const seenOptions: Array<{
    inputId?: string;
    recordedInputMessageId?: string;
    skipInputRecord?: boolean;
  }> = [];
  const sleepDelays: number[] = [];
  const harness = createRuntimeHarness({
    executeTurnCommand: async (_input, opts) => {
      attempts += 1;
      seenOptions.push({
        inputId: opts?.inputId,
        recordedInputMessageId: opts?.recordedInputMessageId,
        skipInputRecord: opts?.skipInputRecord,
      });
      if (attempts <= 2) {
        throw createCoreError(CoreErrorType.ModelError, "conflict", {
          context: { providerErrorCode: "continuation_conflict", statusCode: 409 },
          recoverable: false,
        });
      }
    },
  });

  await runTaskNotificationBatch.call(
    harness.runtime,
    [createNotificationCommand()],
    async (delayMs) => {
      sleepDelays.push(delayMs);
    },
  );

  assert.equal(attempts, 3);
  assert.deepEqual(sleepDelays, [...BACKGROUND_TURN_CONFLICT_RETRY_DELAYS_MS]);
  // 通知与消费事件只持久化一次，绝不重复落库。
  assert.equal(harness.persistedNotices.length, 1);
  assert.equal(harness.addedUserMessages.length, 1);
  assert.equal(harness.appendedEvents.length, 1);
  assert.equal(seenOptions[0]?.skipInputRecord, true);
  assert.equal(seenOptions[1]?.recordedInputMessageId, seenOptions[0]?.recordedInputMessageId);
  assert.equal(seenOptions[2]?.recordedInputMessageId, seenOptions[0]?.recordedInputMessageId);
  assert.notEqual(seenOptions[0]?.inputId, seenOptions[1]?.inputId);
  assert.ok(harness.logEvents.includes("background_task.notification.retry_scheduled"));
  assert.ok(harness.logEvents.includes("background_task.notification.batch_completed"));
});

test("runTaskNotificationBatch aborts retry backoff immediately when a user prompt is enqueued", async () => {
  let attempts = 0;
  let sleepAborted = false;
  const harness = createRuntimeHarness({
    executeTurnCommand: async () => {
      attempts += 1;
      throw createCoreError(CoreErrorType.ModelError, "502", {
        context: { reason: "server_error", statusCode: 502 },
        recoverable: true,
      });
    },
  });

  await runTaskNotificationBatch.call(
    harness.runtime,
    [createNotificationCommand()],
    async (_delayMs, signal) => {
      await new Promise<void>((resolve) => {
        signal.addEventListener("abort", () => {
          sleepAborted = true;
          resolve();
        });
        // 模拟退避期间用户发送新消息入队，应立刻唤醒并让位给用户轮。
        harness.queue.enqueue({
          createdAt: new Date(),
          id: "prompt-1" as RuntimeCommandId,
          input: "user follow-up",
          mode: "prompt",
          priority: "now",
          reject: () => {},
          resolve: () => {},
          traceContext,
        });
      });
    },
  );

  assert.equal(attempts, 1);
  assert.equal(sleepAborted, true);
  assert.ok(harness.logEvents.includes("background_task.notification.retry_preempted"));
  assert.equal(harness.logEvents.includes("background_task.notification.batch_completed"), false);
  assert.equal(harness.logEvents.includes("background_task.notification.batch_failed"), false);
});

test("runTaskNotificationBatch does not retry terminal auth failures or committed terminal assistant replies", async () => {
  let authAttempts = 0;
  const authHarness = createRuntimeHarness({
    executeTurnCommand: async () => {
      authAttempts += 1;
      throw createCoreError(CoreErrorType.ModelError, "unauthorized", {
        context: { reason: "auth_failed", statusCode: 401 },
        recoverable: false,
      });
    },
  });
  await runTaskNotificationBatch.call(
    authHarness.runtime,
    [createNotificationCommand()],
    async () => {
      assert.fail("terminal auth error must not schedule retry");
    },
  );
  assert.equal(authAttempts, 1);
  assert.ok(authHarness.logEvents.includes("background_task.notification.batch_failed"));

  let committedAttempts = 0;
  const committedHarness = createRuntimeHarness({
    executeTurnCommand: async () => {
      committedAttempts += 1;
      committedHarness.history.push({
        message: { role: "assistant", content: "Already answered." },
      });
      throw createCoreError(CoreErrorType.ModelError, "post-turn 502", {
        context: { reason: "server_error", statusCode: 502 },
        recoverable: true,
      });
    },
  });
  await runTaskNotificationBatch.call(
    committedHarness.runtime,
    [createNotificationCommand()],
    async () => {
      assert.fail("committed terminal assistant reply must not be retried");
    },
  );
  assert.equal(committedAttempts, 1);
});

test("subagent-message outer command shares bounded transient retry without duplicating persisted message", async () => {
  let attempts = 0;
  const delays: number[] = [];
  const harness = createRuntimeHarness({
    executeTurnCommand: async () => {
      attempts += 1;
      if (attempts === 1) {
        throw createCoreError(CoreErrorType.ModelError, "transient network", {
          context: { reason: "network_error" },
          recoverable: true,
        });
      }
    },
  });

  await runRuntimeCommand.call(harness.runtime, createSubagentCommand(), async (delayMs) => {
    delays.push(delayMs);
  });

  assert.equal(attempts, 2);
  assert.deepEqual(delays, [BACKGROUND_TURN_TRANSIENT_RETRY_DELAYS_MS[0]]);
  assert.equal(harness.persistedNotices.length, 1);
  assert.equal(harness.addedUserMessages.length, 1);
  assert.ok(harness.logEvents.includes("subagent.response.retry_scheduled"));
  assert.ok(harness.logEvents.includes("subagent.response.command_completed"));
});
