import assert from "node:assert/strict";
import test from "node:test";
import { ModelErrorCode, type MessageWithParts, type TurnId } from "@lcode/contracts";
import { COMPOSER_PREDICTION_TIMEOUT_MS } from "@lcode/shared";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  markComposerPredictionBoundary,
  parseComposerPredictionSuggestion,
  withComposerPrediction,
} from "./composer-prediction.js";
import {
  reviewHarness,
  reviewMessage,
  REVIEW_CURRENT_SESSION,
} from "../../memory/testing/review-test-fixtures.js";

function fixture() {
  const h = reviewHarness();
  const done = reviewMessage(
    REVIEW_CURRENT_SESSION,
    "Updated the implementation. A focused regression would be useful.",
    "msg_done",
  );
  done.info = { ...done.info, role: "assistant" } as MessageWithParts["info"];
  h.transcripts.set(REVIEW_CURRENT_SESSION, [
    reviewMessage(REVIEW_CURRENT_SESSION, "Fix reconnect lease ordering", "msg_user"),
    done,
  ]);
  const runtime = {
    config: {},
    sessionId: REVIEW_CURRENT_SESSION,
    sessionStore: h.store,
    workspaceRoot: h.context.workspaceRoot,
    branchGeneration: 1,
    shuttingDown: false,
    latestConversationMessageId: done.info.id,
    latestAssistantMessageId: done.info.id,
    runtimeCommandQueue: { hasPending: () => false },
    pendingInputReservations: new Map(),
    getSessionModelSelection: () => ({ providerId: "fixture", modelId: "model" }),
    getProjection: async () => ({
      pendingPermissions: [],
      pendingSteerInputs: [],
      activeToolCalls: [],
      backgroundTasks: [],
    }),
  } as unknown as AgentRuntimeInternal;
  const input = {
    selection: { providerId: "fixture", modelId: "model" },
    querySource: "composer_prediction",
    composerPrediction: { sessionId: REVIEW_CURRENT_SESSION, boundaryMessageId: done.info.id },
  };
  return { runtime, input, h };
}

test("recovery has no prediction permission; concurrent live requests share one generation", async () => {
  const { runtime, input } = fixture();
  let calls = 0;
  const generate = async (prepared: typeof input) => {
    calls++;
    assert.equal((prepared as unknown as { tools: unknown[] }).tools.length, 0);
    assert.equal(prepared.composerPrediction, undefined);
    return {
      text: '{"suggestion":"补充断线重连的回归验证"}',
      selection: input.selection,
      finishReason: "stop",
    };
  };
  assert.equal(
    (await withComposerPrediction(runtime, input, undefined, generate as never)).text,
    "",
  );
  assert.equal(calls, 0);
  markComposerPredictionBoundary(
    runtime,
    input.composerPrediction.boundaryMessageId,
    "turn_one" as TurnId,
  );
  const result = await Promise.all([
    withComposerPrediction(runtime, input, undefined, generate as never),
    withComposerPrediction(runtime, input, undefined, generate as never),
  ]);
  assert.equal(calls, 1);
  assert.ok(result.every((r) => r.text === "补充断线重连的回归验证"));
});

function liveFixture() {
  const f = fixture();
  markComposerPredictionBoundary(
    f.runtime,
    f.input.composerPrediction.boundaryMessageId,
    "turn_prediction" as TurnId,
  );
  const manual = {
    ...f.input,
    composerPrediction: { ...f.input.composerPrediction, trigger: "manual" as const },
  };
  return { ...f, manual };
}

test("only the local prediction deadline turns a model cancellation into an empty suggestion", async (t) => {
  const { runtime, input, manual } = liveFixture();
  const deadline = new AbortController();
  const timeout = t.mock.method(AbortSignal, "timeout", (ms: number) => {
    assert.equal(ms, COMPOSER_PREDICTION_TIMEOUT_MS);
    return deadline.signal;
  });
  let calls = 0;
  const cancelled = Object.assign(new Error("cancelled"), {
    code: ModelErrorCode.ModelRequestCancelled,
  });
  const generate = async () => {
    calls++;
    deadline.abort(new DOMException("deadline", "TimeoutError"));
    throw cancelled;
  };
  const options = { abortSignal: new AbortController().signal };
  const result = await withComposerPrediction(runtime, input, options, generate);
  assert.equal(result.text, "");
  assert.equal(result.finishReason, "prediction_deadline");
  assert.deepEqual(await withComposerPrediction(runtime, input, options, generate), result);
  assert.equal(calls, 1);
  timeout.mock.restore();
  await assert.rejects(withComposerPrediction(runtime, manual, options, generate), cancelled);
  assert.equal(calls, 2, "manual requests may try again but upstream cancellation stays visible");
});

test("caller cancellation or an unrelated failure wins over a concurrent deadline", async (t) => {
  for (const external of [true, false]) {
    const { runtime, input } = liveFixture();
    const deadline = new AbortController();
    const caller = new AbortController();
    const timeout = t.mock.method(AbortSignal, "timeout", () => deadline.signal);
    const failure = new Error("upstream failure");
    await assert.rejects(
      withComposerPrediction(runtime, input, { abortSignal: caller.signal }, async (_, signal) => {
        if (external) caller.abort();
        deadline.abort(new DOMException("deadline", "TimeoutError"));
        throw external ? signal.reason : failure;
      }),
      (error) => error === (external ? caller.signal.reason : failure),
    );
    timeout.mock.restore();
  }
});

test("cancelling while loading the projection never starts model generation", async () => {
  const { runtime, input } = liveFixture();
  const caller = new AbortController();
  let calls = 0;
  const pending = withComposerPrediction(
    runtime,
    input,
    { abortSignal: caller.signal },
    async () => {
      calls++;
      return { text: "", selection: input.selection, finishReason: "stop" };
    },
  );
  caller.abort();
  await assert.rejects(pending, (error) => error === caller.signal.reason);
  assert.equal(calls, 0);
});

test("manual waiters replace a cancelled flight only once, never replace a real failure", async () => {
  for (const cancelled of [true, false]) {
    const { runtime, input, manual } = liveFixture();
    const caller = new AbortController();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const failure = new Error("upstream failure");
    let calls = 0;
    const generate = async () => {
      if (++calls === 1) {
        started.resolve();
        await release.promise;
        throw cancelled ? caller.signal.reason : failure;
      }
      return {
        text: '{"suggestion":"运行测试"}',
        selection: input.selection,
        finishReason: "stop",
      };
    };
    const first = withComposerPrediction(runtime, input, { abortSignal: caller.signal }, generate);
    await started.promise;
    const waiters = [1, 2].map(() => withComposerPrediction(runtime, manual, undefined, generate));
    caller.abort();
    release.resolve();
    await assert.rejects(first, (error) => error === (cancelled ? caller.signal.reason : failure));
    if (cancelled) {
      assert.deepEqual(
        (await Promise.all(waiters)).map((r) => r.text),
        ["运行测试", "运行测试"],
      );
      assert.equal(calls, 2);
    } else {
      await Promise.all(
        waiters.map((waiter) => assert.rejects(waiter, (error) => error === failure)),
      );
      assert.equal(calls, 1);
    }
  }
});

test("cancel during the final transcript check neither delivers nor caches a suggestion", async () => {
  const { runtime, input, manual, h } = liveFixture();
  const caller = new AbortController();
  const read = h.store.readTranscriptWindow!.bind(h.store);
  let calls = 0;
  h.store.readTranscriptWindow = async (params) => {
    const result = await read(params);
    if (calls === 1) caller.abort();
    return result;
  };
  const generate = async () => {
    calls++;
    return { text: '{"suggestion":"运行测试"}', selection: input.selection, finishReason: "stop" };
  };
  await assert.rejects(
    withComposerPrediction(runtime, input, { abortSignal: caller.signal }, generate),
    (error) => error === caller.signal.reason,
  );
  assert.equal(
    (await withComposerPrediction(runtime, manual, undefined, generate)).text,
    "运行测试",
  );
  assert.equal(calls, 2);
});

test("new branch or user input invalidates an in-flight prediction and never retries it", async () => {
  const { runtime, input } = fixture();
  markComposerPredictionBoundary(
    runtime,
    input.composerPrediction.boundaryMessageId,
    "turn_one" as TurnId,
  );
  let calls = 0;
  const generate = async () => {
    calls++;
    runtime.branchGeneration++;
    return { text: '{"suggestion":"stale"}', selection: input.selection, finishReason: "stop" };
  };
  assert.equal((await withComposerPrediction(runtime, input, undefined, generate)).text, "");
  assert.equal((await withComposerPrediction(runtime, input, undefined, generate)).text, "");
  assert.equal(calls, 1);
});

test("provider failures consume the one-request permission; tool calls are never accepted", async () => {
  const { runtime, input } = fixture();
  markComposerPredictionBoundary(
    runtime,
    input.composerPrediction.boundaryMessageId,
    "turn_one" as TurnId,
  );
  let calls = 0;
  const generate = async () => {
    calls++;
    throw new Error("Fixture provider failure");
  };
  await assert.rejects(withComposerPrediction(runtime, input, undefined, generate));
  await assert.rejects(withComposerPrediction(runtime, input, undefined, generate));
  assert.equal(calls, 1);
  const fresh = fixture();
  markComposerPredictionBoundary(
    fresh.runtime,
    fresh.input.composerPrediction.boundaryMessageId,
    "turn_one" as TurnId,
  );
  const result = await withComposerPrediction(fresh.runtime, fresh.input, undefined, async () => ({
    text: '{"suggestion":"unauthorized tool call"}',
    selection: input.selection,
    finishReason: "tool_calls",
    toolCalls: [{}] as never,
  }));
  assert.equal(result.text, "");
  assert.equal(result.toolCalls, undefined);
  const truncated = fixture();
  markComposerPredictionBoundary(
    truncated.runtime,
    truncated.input.composerPrediction.boundaryMessageId,
    "turn_one" as TurnId,
  );
  const lengthResult = await withComposerPrediction(
    truncated.runtime,
    truncated.input,
    undefined,
    async () => ({
      text: '{"suggestion":"syntactically complete but truncated output"}',
      selection: input.selection,
      finishReason: "length",
    }),
  );
  assert.equal(lengthResult.text, "");
});

test("a synthetic latest user cannot reopen an older real-user turn for prediction", async () => {
  const { runtime, input, h } = fixture();
  const messages = h.transcripts.get(REVIEW_CURRENT_SESSION)!;
  messages[0]!.info = { ...messages[0]!.info, synthetic: true } as MessageWithParts["info"];
  messages.unshift(reviewMessage(REVIEW_CURRENT_SESSION, "OLDER_REAL_USER_CONTEXT", "old_real"));
  markComposerPredictionBoundary(
    runtime,
    input.composerPrediction.boundaryMessageId,
    "turn_one" as TurnId,
  );
  const result = await withComposerPrediction(runtime, input, undefined, async () =>
    assert.fail("Synthetic turns must not request a prediction"),
  );
  assert.equal(result.text, "");
});

test("cached predictions revalidate source text without issuing a second model call", async () => {
  const { runtime, input, h } = fixture();
  markComposerPredictionBoundary(
    runtime,
    input.composerPrediction.boundaryMessageId,
    "turn_one" as TurnId,
  );
  let calls = 0;
  const generate = async () => {
    calls++;
    return {
      text: '{"suggestion":"next input"}',
      selection: input.selection,
      finishReason: "stop",
    };
  };
  assert.equal(
    (await withComposerPrediction(runtime, input, undefined, generate)).text,
    "next input",
  );
  const part = h.transcripts.get(REVIEW_CURRENT_SESSION)!.at(-1)!.parts[0]!;
  if (part.type === "text") part.text = "Changed result";
  assert.equal((await withComposerPrediction(runtime, input, undefined, generate)).text, "");
  assert.equal(calls, 1);
});

test("parseComposerPredictionSuggestion unwraps fenced or prefixed JSON while keeping strict validation", async () => {
  assert.equal(
    parseComposerPredictionSuggestion('```json\n{"suggestion":"运行单元测试验证修复"}\n```'),
    "运行单元测试验证修复",
  );
  assert.equal(
    parseComposerPredictionSuggestion(
      'Here is the JSON:\n{"suggestion":"按方案 A 更新规格并实现"}',
    ),
    "按方案 A 更新规格并实现",
  );
  // 未知字段、多行文本与非 JSON 文本仍严格拒绝。
  assert.equal(parseComposerPredictionSuggestion('{"suggestion":"ok","extra":true}'), "");
  assert.equal(parseComposerPredictionSuggestion('{"suggestion":"第一行\\n第二行"}'), "");
  assert.equal(parseComposerPredictionSuggestion("直接回复正文"), "");

  const { runtime, input, h } = fixture();
  markComposerPredictionBoundary(
    runtime,
    input.composerPrediction.boundaryMessageId,
    "turn_one" as TurnId,
    "msg_user",
  );
  let capturedMaxOutputTokens: number | undefined;
  const result = await withComposerPrediction(runtime, input, undefined, async (prepared) => {
    capturedMaxOutputTokens = prepared.maxOutputTokens;
    return {
      text: '```json\n{"suggestion":"补充边界回归测试"}\n```',
      selection: input.selection,
      finishReason: "stop",
    };
  });
  assert.equal(capturedMaxOutputTokens, undefined);
  assert.equal(h.windows.at(-1)?.partFilter, "searchable_text");
  assert.equal(result.text, "补充边界回归测试");
});

test("in-turn synthetic reminders and mid-turn auto-compaction preserve real user turn prediction while standalone synthetic turns stay rejected", async () => {
  const { runtime, input, h } = fixture();
  const stepOne = reviewMessage(REVIEW_CURRENT_SESSION, "正在排查工具输出与压缩边界", "msg_step_1");
  stepOne.info = {
    ...stepOne.info,
    role: "assistant",
    parentID: "msg_user" as never,
    finish: "tool-calls",
  } as MessageWithParts["info"];
  stepOne.parts.push({
    id: "part_compact_boundary" as never,
    sessionID: REVIEW_CURRENT_SESSION,
    messageID: "msg_step_1" as never,
    type: "compaction",
    auto: true,
  } as MessageWithParts["parts"][number]);

  const compactSummary = reviewMessage(
    REVIEW_CURRENT_SESSION,
    "COMPACT_DERIVED_SUMMARY_SHOULD_BE_EXCLUDED",
    "msg_compact_summary",
  );
  compactSummary.info = {
    ...compactSummary.info,
    role: "assistant",
    summary: true,
  } as MessageWithParts["info"];

  const inTurnReminder = reviewMessage(
    REVIEW_CURRENT_SESSION,
    "IN_TURN_SYNTHETIC_REMINDER_SHOULD_BE_IGNORED",
    "msg_reminder",
  );
  inTurnReminder.info = {
    ...inTurnReminder.info,
    role: "user",
    synthetic: true,
  } as MessageWithParts["info"];
  inTurnReminder.parts = inTurnReminder.parts.map((part) =>
    part.type === "text" ? { ...part, synthetic: true } : part,
  );

  const done = reviewMessage(
    REVIEW_CURRENT_SESSION,
    "已完成根因定位。是否需要同步更新规格并修复这 6 处问题？",
    "msg_done",
  );
  done.info = {
    ...done.info,
    role: "assistant",
    parentID: "msg_user" as never,
    finish: "stop",
  } as MessageWithParts["info"];

  h.transcripts.set(REVIEW_CURRENT_SESSION, [
    reviewMessage(REVIEW_CURRENT_SESSION, "排查下一步输入建议不生效的原因", "msg_user"),
    stepOne,
    compactSummary,
    inTurnReminder,
    done,
  ]);

  markComposerPredictionBoundary(runtime, done.info.id, "turn_multi_step" as TurnId, "msg_user");
  let capturedPrompt = "";
  const result = await withComposerPrediction(runtime, input, undefined, async (prepared) => {
    capturedPrompt = String(prepared.messages?.[1]?.content ?? "");
    return {
      text: '{"suggestion":"更新规格并将这 6 处问题全部修复"}',
      selection: input.selection,
      finishReason: "stop",
    };
  });
  assert.equal(result.text, "更新规格并将这 6 处问题全部修复");
  assert.ok(capturedPrompt.includes("排查下一步输入建议不生效的原因"));
  assert.ok(capturedPrompt.includes("是否需要同步更新规格并修复这 6 处问题？"));
  assert.ok(!capturedPrompt.includes("COMPACT_DERIVED_SUMMARY_SHOULD_BE_EXCLUDED"));
  assert.ok(!capturedPrompt.includes("IN_TURN_SYNTHETIC_REMINDER_SHOULD_BE_IGNORED"));

  // 独立后台/合成轮次紧跟在已完成的真实用户轮次之后时，仍必须拒绝。
  const backgroundSynthetic = reviewMessage(
    REVIEW_CURRENT_SESSION,
    "BACKGROUND_TASK_NOTIFY",
    "msg_bg_user",
  );
  backgroundSynthetic.info = {
    ...backgroundSynthetic.info,
    role: "user",
    synthetic: true,
  } as MessageWithParts["info"];
  const backgroundDone = reviewMessage(
    REVIEW_CURRENT_SESSION,
    "Background task finished.",
    "msg_bg_done",
  );
  backgroundDone.info = {
    ...backgroundDone.info,
    role: "assistant",
    parentID: "msg_bg_user" as never,
    finish: "stop",
  } as MessageWithParts["info"];
  h.transcripts.get(REVIEW_CURRENT_SESSION)!.push(backgroundSynthetic, backgroundDone);
  runtime.latestAssistantMessageId = backgroundDone.info.id;
  runtime.latestConversationMessageId = backgroundDone.info.id;
  markComposerPredictionBoundary(runtime, backgroundDone.info.id, "turn_bg" as TurnId);
  const bgResult = await withComposerPrediction(
    runtime,
    {
      ...input,
      composerPrediction: {
        sessionId: REVIEW_CURRENT_SESSION,
        boundaryMessageId: backgroundDone.info.id,
      },
    },
    undefined,
    async () => assert.fail("Standalone synthetic turn must not call model"),
  );
  assert.equal(bgResult.text, "");
});

test("long turns exceeding 6000 characters or 256 step messages preserve both opening user request and final assistant conclusion", async () => {
  const { runtime, input, h } = fixture();
  const longUser = reviewMessage(
    REVIEW_CURRENT_SESSION,
    `用户长请求开头标识 ${"甲".repeat(2600)}`,
    "msg_user",
  );
  const steps: MessageWithParts[] = [];
  for (let idx = 0; idx < 260; idx += 1) {
    const step = reviewMessage(
      REVIEW_CURRENT_SESSION,
      `中间排查步骤_${idx}_${"乙".repeat(30)}`,
      `msg_step_${idx}`,
    );
    step.info = {
      ...step.info,
      role: "assistant",
      parentID: "msg_user" as never,
      finish: "tool-calls",
    } as MessageWithParts["info"];
    steps.push(step);
  }
  const done = reviewMessage(
    REVIEW_CURRENT_SESSION,
    `${"丙".repeat(4500)} 最终收尾锚点：请确认是否立即运行回归测试？`,
    "msg_done",
  );
  done.info = {
    ...done.info,
    role: "assistant",
    parentID: "msg_user" as never,
    finish: "stop",
  } as MessageWithParts["info"];
  h.transcripts.set(REVIEW_CURRENT_SESSION, [longUser, ...steps, done]);

  markComposerPredictionBoundary(runtime, done.info.id, "turn_huge" as TurnId, "msg_user");
  let capturedConversation = "";
  const result = await withComposerPrediction(runtime, input, undefined, async (prepared) => {
    const parsed = JSON.parse(String(prepared.messages?.[1]?.content ?? "{}")) as {
      conversation: string;
    };
    capturedConversation = parsed.conversation;
    return {
      text: '{"suggestion":"立即运行回归测试"}',
      selection: input.selection,
      finishReason: "stop",
    };
  });
  assert.equal(result.text, "立即运行回归测试");
  assert.ok(capturedConversation.length <= 6000);
  assert.ok(capturedConversation.includes("用户长请求开头标识"));
  assert.ok(capturedConversation.endsWith("最终收尾锚点：请确认是否立即运行回归测试？"));
});

test("manual trigger works on resumed idle boundary without granting auto permission, and shares cache with fingerprint validation", async () => {
  const { runtime, input, h } = fixture();
  const manualInput = {
    ...input,
    composerPrediction: { ...input.composerPrediction, trigger: "manual" as const },
  };
  let calls = 0;
  const generate = async () => {
    calls++;
    return {
      text: '{"suggestion":"检查冷恢复后的回归场景"}',
      selection: input.selection,
      finishReason: "stop",
    };
  };

  // 无 live 许可时，自动触发仍必须零调用。
  assert.equal((await withComposerPrediction(runtime, input, undefined, generate)).text, "");
  assert.equal(calls, 0);

  // 手动 Tab 触发对合法空闲边界生成一次，并缓存同指纹结果。
  assert.equal(
    (await withComposerPrediction(runtime, manualInput, undefined, generate)).text,
    "检查冷恢复后的回归场景",
  );
  assert.equal(calls, 1);

  // 手动补建边界绝不能放行后续自动触发。
  assert.equal((await withComposerPrediction(runtime, input, undefined, generate)).text, "");
  assert.equal(calls, 1);

  // 重复手动请求在来源未变时直接复用缓存，不产生二次调用。
  assert.equal(
    (await withComposerPrediction(runtime, manualInput, undefined, generate)).text,
    "检查冷恢复后的回归场景",
  );
  assert.equal(calls, 1);

  // 来源正文变化后缓存失效且不泄露旧建议。
  const part = h.transcripts.get(REVIEW_CURRENT_SESSION)!.at(-1)!.parts[0]!;
  if (part.type === "text") part.text = "Mutated after cache";
  assert.equal((await withComposerPrediction(runtime, manualInput, undefined, generate)).text, "");
  assert.equal(calls, 1);
});

test("manual trigger retries once after auto empty or failure while auto stays single-use, and shares in-flight requests", async () => {
  // 1. 自动返回空建议后，手动可再请求一次，而第二次自动仍不重试。
  const emptyAuto = fixture();
  markComposerPredictionBoundary(
    emptyAuto.runtime,
    emptyAuto.input.composerPrediction.boundaryMessageId,
    "turn_empty" as TurnId,
    "msg_user",
  );
  let emptyCalls = 0;
  const emptyGenerate = async () => {
    emptyCalls++;
    return {
      text: emptyCalls === 1 ? '{"suggestion":""}' : '{"suggestion":"运行端到端验证"}',
      selection: emptyAuto.input.selection,
      finishReason: "stop",
    };
  };
  assert.equal(
    (await withComposerPrediction(emptyAuto.runtime, emptyAuto.input, undefined, emptyGenerate))
      .text,
    "",
  );
  assert.equal(
    (await withComposerPrediction(emptyAuto.runtime, emptyAuto.input, undefined, emptyGenerate))
      .text,
    "",
  );
  assert.equal(emptyCalls, 1);
  assert.equal(
    (
      await withComposerPrediction(
        emptyAuto.runtime,
        {
          ...emptyAuto.input,
          composerPrediction: { ...emptyAuto.input.composerPrediction, trigger: "manual" },
        },
        undefined,
        emptyGenerate,
      )
    ).text,
    "运行端到端验证",
  );
  assert.equal(emptyCalls, 2);

  // 2. 自动抛错后，手动可显式发起一次新请求；并发自动+手动共享单飞。
  const failedAuto = fixture();
  markComposerPredictionBoundary(
    failedAuto.runtime,
    failedAuto.input.composerPrediction.boundaryMessageId,
    "turn_fail" as TurnId,
    "msg_user",
  );
  let failCalls = 0;
  let releaseFlight: (() => void) | undefined;
  const failGenerate = async () => {
    failCalls++;
    if (failCalls === 1) throw new Error("Transient failure");
    await new Promise<void>((resolve) => {
      releaseFlight = resolve;
    });
    return {
      text: '{"suggestion":"核对失败日志并重试"}',
      selection: failedAuto.input.selection,
      finishReason: "stop",
    };
  };
  await assert.rejects(
    withComposerPrediction(failedAuto.runtime, failedAuto.input, undefined, failGenerate),
  );
  await assert.rejects(
    withComposerPrediction(failedAuto.runtime, failedAuto.input, undefined, failGenerate),
  );
  assert.equal(failCalls, 1);

  const manualReq = {
    ...failedAuto.input,
    composerPrediction: { ...failedAuto.input.composerPrediction, trigger: "manual" as const },
  };
  const firstManual = withComposerPrediction(
    failedAuto.runtime,
    manualReq,
    undefined,
    failGenerate,
  );
  const secondManual = withComposerPrediction(
    failedAuto.runtime,
    manualReq,
    undefined,
    failGenerate,
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  releaseFlight?.();
  const [r1, r2] = await Promise.all([firstManual, secondManual]);
  assert.equal(failCalls, 2);
  assert.equal(r1.text, "核对失败日志并重试");
  assert.equal(r2.text, "核对失败日志并重试");
});

test("manual trigger rejects ineligible runtimes, active turns, stale boundaries, error/summary messages, and synthetic turns", async () => {
  const assertNoCall = async () => assert.fail("Ineligible manual trigger must not call model");

  // 子会话与非交互任务拒绝。
  for (const config of [{ parentSessionId: "parent-1" }, { taskType: "automation" }]) {
    const f = fixture();
    f.runtime.config = config as never;
    const result = await withComposerPrediction(
      f.runtime,
      { ...f.input, composerPrediction: { ...f.input.composerPrediction, trigger: "manual" } },
      undefined,
      assertNoCall,
    );
    assert.equal(result.text, "");
  }

  // 进行中轮次或过期边界消息拒绝。
  const busy = fixture();
  busy.runtime.activeTurn = { turnId: "turn_running", pendingInputs: [] } as never;
  assert.equal(
    (
      await withComposerPrediction(
        busy.runtime,
        {
          ...busy.input,
          composerPrediction: { ...busy.input.composerPrediction, trigger: "manual" },
        },
        undefined,
        assertNoCall,
      )
    ).text,
    "",
  );
  const stale = fixture();
  stale.runtime.latestConversationMessageId = "msg_newer" as never;
  assert.equal(
    (
      await withComposerPrediction(
        stale.runtime,
        {
          ...stale.input,
          composerPrediction: { ...stale.input.composerPrediction, trigger: "manual" },
        },
        undefined,
        assertNoCall,
      )
    ).text,
    "",
  );

  // 错误助手消息、压缩摘要或未收口 tool-calls 助手消息均拒绝。
  for (const patch of [
    { error: { name: "Error", message: "boom" } },
    { summary: true },
    { finish: "tool-calls" },
  ]) {
    const bad = fixture();
    const last = bad.h.transcripts.get(REVIEW_CURRENT_SESSION)!.at(-1)!;
    last.info = { ...last.info, ...patch } as MessageWithParts["info"];
    assert.equal(
      (
        await withComposerPrediction(
          bad.runtime,
          {
            ...bad.input,
            composerPrediction: { ...bad.input.composerPrediction, trigger: "manual" },
          },
          undefined,
          assertNoCall,
        )
      ).text,
      "",
    );
  }
});
