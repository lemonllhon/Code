import assert from "node:assert/strict";
import test from "node:test";
import { formatTaskNotification, formatWorkflowProviderStopError } from "@lcode/core";
import type {
  AskWaitInfo,
  InstanceRef,
  WorkflowError,
  WorkflowReportSink,
} from "@lcode/dynamic-workflow";
import { handleModelTurnFailure } from "./workflow-driver-model-failure.js";
import { terminalErrorField, toSessionSummary } from "./dynamic-workflow-run-observation.js";
import type { SessionState } from "./workflow-driver-types.js";

const instance: InstanceRef = { siteId: "ask#1", ordinal: 1 };
const transientFailure = {
  name: "AiSdkModelAdapterError",
  message: "fixture transport failure",
  code: "network_error",
  context: { reason: "network_error", retryable: true },
};

test("driver redrive reports the next physical attempt without changing its backoff or internal retry count", () => {
  const waits: AskWaitInfo[] = [];
  const timers: Array<{ callback: () => void; delay: number }> = [];
  const state = {
    currentInstance: instance,
    actor: { siteId: "actor#1", ordinal: 1 },
    actorName: "fixture",
    transientAttempts: 0,
    cancelled: false,
    accepted: false,
  } as SessionState;
  let redriven = 0;
  const host = {
    deps: {
      clock: {
        random: () => 1,
        schedule: (callback: () => void, delay: number) => {
          timers.push({ callback, delay });
          return () => {};
        },
      },
    },
    sink: {
      askWaiting: (_instance: InstanceRef, wait: AskWaitInfo) => {
        waits.push(wait);
      },
    } as WorkflowReportSink,
    isDisposed: () => false,
    runTurn: () => {
      redriven++;
    },
  };
  assert.equal(handleModelTurnFailure(host, state, instance, transientFailure), true);
  assert.deepEqual(waits, [
    { cause: "backoff", reason: "network_error", attempt: 2, delayMs: 2_000 },
  ]);
  assert.equal(state.transientAttempts, 1);
  assert.equal(timers[0]?.delay, 2_000);
  timers[0]?.callback();
  assert.equal(redriven, 1);
  handleModelTurnFailure(host, state, instance, transientFailure);
  assert.deepEqual(waits.at(-1), {
    cause: "backoff",
    reason: "network_error",
    attempt: 3,
    delayMs: 4_000,
  });
  assert.equal(state.transientAttempts, 2);
  state.cancelled = true;
  timers[1]?.callback();
  assert.equal(redriven, 1);
});

function captureStop(providerCode: string, message: string, reason = "unknown") {
  const stops: WorkflowError[] = [];
  const cause = {
    name: "AiSdkModelAdapterError",
    code: "model_request_failed",
    message,
    context: { reason, retryable: false, providerCode },
  };
  const state = {
    actorName: "planner",
    actor: { siteId: "actor#1", ordinal: 1 },
    transientAttempts: 0,
  } as SessionState;
  const handled = handleModelTurnFailure(
    {
      deps: { clock: { schedule: () => assert.fail("unexpected schedule") } },
      sink: {
        stopRun: (error: WorkflowError) => {
          stops.push(error);
        },
      } as WorkflowReportSink,
      isDisposed: () => false,
      runTurn: () => assert.fail("unexpected redrive"),
    },
    state,
    instance,
    cause,
  );
  assert.equal(handled, true);
  assert.equal(state.transientAttempts, 0);
  assert.equal(stops.length, 1);
  assert.equal(stops[0]!.cause, cause);
  assert.equal(stops[0]!.code, "ProviderStop");
  return stops[0]!.toJSON();
}

for (const [kind, detail] of [
  ["transport", "回传工具结果时连接异常"],
  ["read", "读取工具回执失败"],
  ["invalid", "无法识别工具回执"],
] as const) {
  test(`planner ${kind} acknowledgement loss pauses once and preserves only safe guidance`, () => {
    const code = `tool_ack_unconfirmed_${kind}`;
    const safe = `${detail}（本批第 4/10 项），无法确认结果是否已送达。请等待 17 秒并核实工具执行结果后再继续。`;
    const failure = captureStop(code, safe);
    assert.equal(failure.providerStop?.kind, "other");
    assert.equal(failure.providerStop?.providerCode, code);
    assert.equal(failure.providerStop?.rawMessage, safe);
    assert.ok(failure.message.includes(safe));
    assert.ok(failure.message.includes(code));
    assert.match(failure.message, /planner/);
    assert.match(failure.message, /暂停/);
    assert.match(failure.message, /未自动重试/);
    assert.match(failure.message, /重新派发/);
    assert.doesNotMatch(failure.message, /permanent|unknown|refused/i);
    const notification = formatTaskNotification({
      taskType: "local_workflow",
      taskId: "run-1",
      status: "killed",
      runStatus: "stopped",
      summary: "Fixture",
      failure,
      stopReason: "provider",
      deliveryGuidance: true,
    });
    assert.ok(notification.includes(safe));
    assert.match(notification, /paused/i);
    assert.match(notification, /verify/i);
    assert.match(notification, /re-dispatch/i);
    assert.doesNotMatch(notification, /permanent|refused|a provider-side error stopped/i);
    const unsafe = safe + " PRIVATE_FIXTURE";
    assert.doesNotMatch(JSON.stringify(captureStop(code, unsafe)), /PRIVATE_FIXTURE/);
    const legacy = formatWorkflowProviderStopError(
      {
        ...failure,
        message: "old permanent error",
        providerStop: { ...failure.providerStop!, rawMessage: unsafe },
      },
      "run-1",
    );
    assert.ok(legacy.includes(code));
    assert.ok(legacy.includes(detail));
    assert.doesNotMatch(legacy, /PRIVATE_FIXTURE|permanent|refused/i);
  });
}

test("lost observation is not an acknowledgement timeout, and message text never routes a stop", () => {
  const lost = captureStop("thread_observation_lost", "PRIVATE_FIXTURE");
  assert.match(lost.message, /无法确认本轮执行结果/);
  assert.doesNotMatch(JSON.stringify(lost), /PRIVATE_FIXTURE|permanent|请等待/);
  assert.doesNotMatch(formatWorkflowProviderStopError(lost, "run-1"), /refused|请等待/);
  const auth = captureStop("auth_error", "tool_ack_unconfirmed_transport", "auth_failed");
  assert.equal(auth.providerStop?.kind, "auth");
  assert.match(formatWorkflowProviderStopError(auth, "run-1"), /sign in/i);
  const quota = captureStop("insufficient_quota", "quota reached");
  assert.match(formatWorkflowProviderStopError(quota, "run-1"), /quota is exhausted/);
});

test("reopening a legacy workflow shows the same safe pause in the details and session list", () => {
  const safe =
    "回传工具结果时连接异常（本批第 4/10 项），无法确认结果是否已送达。请等待 30 秒并核实工具执行结果后再继续。";
  const current = captureStop("tool_ack_unconfirmed_transport", safe);
  const legacy = { ...current, message: "old permanent model-side error" };
  const row = {
    runId: "run-1",
    status: "stopped" as const,
    stopReason: "provider" as const,
    caps: { maxConcurrency: 1 },
    spentTokens: 0,
    timeCreated: 1,
    timeUpdated: 2,
    failure: legacy,
  };
  assert.deepEqual(terminalErrorField("stopped", undefined, row).error, current);
  assert.equal(toSessionSummary(row).failureMessage, current.message);
  assert.equal(legacy.message, "old permanent model-side error");
  const unsafe = {
    ...legacy,
    providerStop: { ...legacy.providerStop!, rawMessage: "PRIVATE_FIXTURE" },
  };
  const detail = terminalErrorField("stopped", undefined, { failure: unsafe });
  assert.doesNotMatch(JSON.stringify(detail), /PRIVATE_FIXTURE|permanent/);
  assert.match(detail.error!.message, /请核实/);
});
