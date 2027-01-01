import assert from "node:assert/strict";
import test from "node:test";
import type { ModelToolContract } from "@lcode/contracts";
import type { ToolExecutionResult } from "../deps.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import {
  continueAfterChecklistText,
  isOrdinaryChecklistReply,
  nextTodoReview,
  planTodoReminder,
  prepareTurnTodoReminder,
} from "./turn-todo-review.js";
import type { AgentRuntimeInternal } from "../internal.js";

const work = { toolName: "Git", success: true, output: {} };
function write(status?: "in_progress" | "pending" | "completed", success = true) {
  const todos = status ? [{ content: "Check references", priority: "medium", status }] : [];
  return {
    toolName: "TodoWrite",
    success,
    output: {
      oldTodos: [],
      todos,
      summary: {
        total: todos.length,
        completed: Number(status === "completed"),
        pending: Number(status === "pending"),
        inProgress: Number(status === "in_progress"),
      },
    },
  };
}

type Result = Pick<ToolExecutionResult, "toolName" | "success" | "output">;
const review = (...results: Result[]) => nextTodoReview(undefined, results);
const tools = [{ name: "TodoWrite" }];
const state = (todoReview: RegularTurnLoopState["todoReview"]) => ({ todoReview });

test("a batch uses the last successful checklist, including a clear, in declaration order", () => {
  const pending = review(write("pending"));
  assert.equal(planTodoReminder(state(pending), tools, false)?.kind, "periodic");
  assert.equal(review(work)?.progress, undefined);
  const active = nextTodoReview(pending, [work, write("completed", false)]);
  const plan = planTodoReminder(state(active), tools, false);
  assert.equal(plan?.kind, "review");
  assert.match(plan.content, /0\/1/);
  assert.equal(review(work, write("pending"), work)?.progress, active?.progress);
  assert.equal(nextTodoReview(active, [write("completed"), work])?.progress, undefined);
  assert.equal(nextTodoReview(active, [work, write()])?.progress, undefined);
  assert.equal(review(write("in_progress"), work, write("completed"))?.progress, undefined);
  assert.equal(review(write("pending", false), work)?.progress, undefined);
});

const catalog = ["TodoWrite", "Git"].map((name) => ({ name, inputSchema: {} }));
const runtime = {
  config: { taskType: "interactive" },
  getPlanEnabled: () => false,
  sessionStore: {},
} as unknown as AgentRuntimeInternal;
function working(batches: Result[][], overrides: Partial<RegularTurnLoopState> = {}) {
  let todoReview: RegularTurnLoopState["todoReview"];
  for (const batch of batches) todoReview = nextTodoReview(todoReview, batch);
  return {
    todoReview,
    turnRecallQuery: "test",
    currentUserMessageId: "fixture-user",
    turnAbortSignal: new AbortController().signal,
    turnRequestState: { entries: [] },
    ...overrides,
  } as RegularTurnLoopState;
}
const longWork = [[work, work], [work, work], [work]];
const prepare = async (s: RegularTurnLoopState) =>
  (await prepareTurnTodoReminder(runtime, s, catalog, false)).tools;

test("a stable catalog preserves only client declarations and reprojects permissions on resume", async () => {
  const s = working(longWork);
  Object.assign(s, { model: { properties: { requiresStableToolCatalog: true } } });
  const clients = [...catalog, { name: "Bash", inputSchema: {} }];
  const tools: ModelToolContract[] = [
    ...clients,
    { name: "Inline", inputSchema: {}, execute: async () => assert.fail() },
    { name: "Remote", inputSchema: {}, executionMode: "providerNative" },
    {
      name: "Search",
      inputSchema: {},
      providerNative: {
        kind: "provider_native",
        logicalName: "Search",
        providerToolName: "search",
        fallback: "disabled",
      },
    },
  ];
  s.capabilityRequest = { tools, candidateCount: tools.length, admit: () => "stale_registration" };
  for (let attempt = 0; attempt < 2; attempt++) {
    const step = await prepareTurnTodoReminder(runtime, s, tools, false);
    assert.equal(step.checklistOnly, true);
    assert.deepEqual(step.tools, clients);
    assert.equal(s.capabilityRequest.admit("Bash"), "todo_review_required");
    assert.equal(s.capabilityRequest.admit("TodoWrite"), "stale_registration");
    assert.equal(s.turnRequestState.entries.length, 1);
  }
  s.todoReview = nextTodoReview(s.todoReview, [write("in_progress")]);
  s.capabilityRequest = undefined;
  assert.deepEqual(await prepare(s), catalog);
  const notice = JSON.stringify(s.turnRequestState.entries.at(-1));
  assert.match(notice, /\bGit\b/);
  assert.doesNotMatch(notice, /Bash|Edit|Write|Search/);
  assert.equal(s.capabilityRequest, undefined);
});

test("checklist projection preserves exceptional finishes and provider-executed results", () => {
  const result = { text: "Report", usage: {}, finishReason: "stop" };
  for (const rawFinishReason of ["stop", "end_turn", "STOP", "completed"])
    assert.ok(isOrdinaryChecklistReply({ ...result, providerMetadata: { rawFinishReason } }));
  for (const finishReason of ["length", "unknown", "content-filter", "error"])
    assert.equal(isOrdinaryChecklistReply({ ...result, finishReason }), false);
  assert.equal(isOrdinaryChecklistReply({ ...result, nativeIncomplete: true }), false);
  assert.equal(isOrdinaryChecklistReply({ ...result, text: "", blankStop: true }), false);
  assert.equal(
    isOrdinaryChecklistReply({
      ...result,
      toolCalls: [{ name: "provider", id: "owned", input: {}, providerExecuted: true }],
    }),
    false,
  );
});

test("only a dedicated checklist request withholds assistant text", async () => {
  const onlyTodo = catalog.slice(0, 1);
  assert.deepEqual(await prepareTurnTodoReminder(runtime, working([]), onlyTodo, false), {
    tools: onlyTodo,
  });
  const s = working(longWork);
  assert.deepEqual(await prepareTurnTodoReminder(runtime, s, catalog, false), {
    tools: onlyTodo,
    checklistOnly: true,
  });
  assert.deepEqual(await prepareTurnTodoReminder(runtime, s, catalog, true), { tools: catalog });
  assert.equal(finish(s), false);
});

test("create once after substantial work, with a narrowed admission snapshot", async () => {
  const s = working(longWork);
  s.capabilityRequest = { tools: catalog, candidateCount: 2, admit: () => "stale_registration" };
  assert.deepEqual(await prepare(s), [catalog[0]]);
  assert.equal(s.capabilityRequest.admit("Git"), "todo_review_required");
  assert.equal(s.capabilityRequest.admit("TodoWrite"), "stale_registration");
  assert.deepEqual(await prepare(s), [catalog[0]], "same tools when rebuilding an unanswered step");
  assert.equal(s.turnRequestState.entries.length, 1, "retry preserves the request prefix");
  const instruction = JSON.stringify(s.turnRequestState.entries);
  assert.match(instruction, /Only this request is temporarily limited to TodoWrite/);
  assert.match(instruction, /Wait for the TodoWrite result/);
  assert.doesNotMatch(instruction, /end (?:this|your) response/i);
  assert.match(instruction, /no other tool/i);
  assert.doesNotMatch(instruction, /Then continue with the remaining work/);
  s.todoReview = nextTodoReview(s.todoReview, [write("pending", false)]);
  assert.deepEqual(await prepare(s), catalog);
});

test("refresh open work, never force a cleared or completed list back into existence", async () => {
  const batches = Array.from({ length: 6 }, () => [work]);
  const s = working([[write("pending")], ...batches]);
  assert.deepEqual(await prepare(s), [catalog[0]]);
  assert.match(JSON.stringify(s.turnRequestState.entries), /Update the checklist/);
  assert.equal(s.capabilityRequest?.admit("Bash"), "todo_review_required");
  for (const closed of [write("completed"), write()]) {
    assert.deepEqual(await prepare(working([[closed], ...batches])), catalog);
  }
});

async function checkpoint(results: Result[] = [write("in_progress")]) {
  const s = working(longWork);
  await prepare(s);
  s.todoReview = nextTodoReview(s.todoReview, results);
  return s;
}

const progress =
  "已更新任务清单：预检、核验与专项回归已完成，说明已写入；下一步执行 `build:check`。";
function finish(s: RegularTurnLoopState, text = progress) {
  s.modelResponse = text;
  return continueAfterChecklistText(runtime, s, { text, finishReason: "stop", usage: {} });
}

test("a committed checklist restores work instructions once, even across request rebuilds", async () => {
  const s = await checkpoint();
  s.turnRequestState.entries = []; // 全量压缩后旧提示的锚点可能已不存在。
  assert.deepEqual(await prepare(s), catalog);
  await prepare(s);
  assert.equal(s.turnRequestState.entries.length, 1);
  assert.match(JSON.stringify(s.turnRequestState.entries), /The checklist update is complete/);
  assert.ok(finish(s));
  assert.equal(finish(s), false);
  const second = await checkpoint();
  s.todoReview = second.todoReview;
  await prepare(s);
  assert.equal(finish(s), false, "one extra progress check per turn");
});

test("a pending checklist restores the task once without granting an extra progress step", async () => {
  const s = await checkpoint([write("pending")]);
  assert.deepEqual(await prepare(s), catalog);
  await prepare(s);
  const entries = JSON.stringify(s.turnRequestState.entries);
  assert.equal(entries.split("The checklist update is complete").length - 1, 1);
  assert.match(entries, /Normal tools are available again/);
  assert.equal(finish(s), false);
});

test("ordinary, missing, mixed, cleared or failed writes cannot arm a progress continuation", async () => {
  for (const s of [
    working([[write("in_progress")]]),
    working([[write("pending")]]),
    await checkpoint([write()]),
    await checkpoint([write("completed")]),
    await checkpoint([write("pending"), work]),
    await checkpoint([write("pending", false)]),
    await checkpoint([write("in_progress", false)]),
    await checkpoint([write("in_progress"), { ...work, success: false }]),
  ]) {
    await prepare(s);
    assert.doesNotMatch(
      JSON.stringify(s.turnRequestState.entries),
      /The checklist update is complete/,
    );
    assert.equal(finish(s), false);
  }
});

test("a new guide supersedes the checklist restriction even before the write", async () => {
  const s = working(longWork);
  assert.deepEqual(await prepare(s), [catalog[0]]);
  Object.assign(s, { currentUserMessageId: "new-guide", capabilityRequest: undefined });
  assert.deepEqual(await prepare(s), catalog);
  assert.equal(s.capabilityRequest, undefined);
  assert.equal(finish(s), false);
  assert.deepEqual(await prepare(s), catalog);
});

test("new instructions, restricted requests, provider tools and cancellation supersede a progress check", async () => {
  for (const change of [
    { currentUserMessageId: "guide" },
    { automationId: "automation" },
    { maxTurnsSoftWarningNotified: true },
    { maxTurnsWrapUpActive: true },
    { turnAbortSignal: AbortSignal.abort() },
    { pendingStreamRecoveryRequest: {} },
  ]) {
    for (const status of ["pending", "in_progress"] as const) {
      const s = await checkpoint([write(status)]);
      Object.assign(s, change);
      assert.deepEqual(await prepare(s), catalog);
      assert.doesNotMatch(
        JSON.stringify(s.turnRequestState.entries),
        /The checklist update is complete/,
      );
      assert.equal(finish(s), false);
    }
  }
  for (const [tools, recovering] of [
    [catalog, true],
    [catalog.slice(0, 1), false],
  ] as const) {
    const s = await checkpoint();
    await prepareTurnTodoReminder(runtime, s, tools, recovering);
    assert.equal(finish(s), false);
  }
  for (const result of [
    { finishReason: "length" },
    { nativeIncomplete: true as const },
    { blankStop: true as const },
    { toolCalls: [{ name: "provider", id: "owned", input: {}, providerExecuted: true }] },
  ]) {
    const s = await checkpoint();
    await prepare(s);
    s.modelResponse = progress;
    assert.equal(
      continueAfterChecklistText(runtime, s, {
        text: progress,
        usage: {},
        finishReason: "stop",
        ...result,
      }),
      false,
    );
  }
});

test("only a concrete next action immediately after the checklist can prompt further work", async () => {
  for (const text of [
    "核对结束。我接下来会运行测试。",
    "Preflight is complete. Next, I’ll verify the results.",
  ]) {
    const s = await checkpoint();
    await prepare(s);
    assert.ok(finish(s, text), text);
  }
  const s = await checkpoint();
  await prepare(s);
  s.todoReview = nextTodoReview(s.todoReview, [work]);
  assert.equal(finish(s), false);
});

test("blocked, waiting, conditional or delivered replies are not plans to act", async () => {
  for (const text of [
    "已完成核对。下一步执行命令前需要你的批准。",
    "等待审批通过后，下一步执行检查。",
    "检查失败，连接中断，下一步执行前先修复连接。",
    "已停止。下一步执行部署需重新确认。",
    "已完成。下一步建议执行回归。",
    "下一步执行回归吗？",
    "结果尚未确认。接下来运行前先核实。",
    "检查完毕，下一步执行前先征得同意。",
    "下一步执行计划仅供参考，不再操作。",
    "下一步运行测试，前提是环境恢复。",
    "Next, I will pause until further instructions.",
    "Next, I will not deploy.",
    "Next, I will run tests after receiving consent.",
    "Next, I will run checks only when authorized.",
    "接下来运行测试。全部通过，任务已完成。",
    "Next, I will run tests. All tests passed.",
    "Tests are blocked. Next, I will run the build once approved.",
    "Awaiting your input. Next, I will run tests.",
    "Report delivered. Next, you can run the build.",
    "All checks passed.",
  ]) {
    const s = await checkpoint();
    await prepare(s);
    assert.equal(finish(s, text), false, text);
  }
});

test("no checkpoint for small, parallel, unavailable, internal or recovery requests", async () => {
  for (const s of [
    working([[work, work, work, work, work]]),
    working([[work], [work], [work], [work], [{ ...work, success: false }]]),
    working([[work], [work], [work], [work], [{ ...work, output: { isError: true } }]]),
    working([
      [work],
      [work],
      [work],
      [work],
      [
        {
          toolName: "Bash",
          success: true,
          output: { status: "failed", exitCode: 1, interrupted: false },
        },
      ],
    ]),
    working(longWork, { turnRecallQuery: undefined }),
    working(longWork, { maxTurnsSoftWarningNotified: true }),
    working(longWork, { automationId: "test" }),
  ])
    assert.deepEqual(await prepare(s), catalog);
  const s = working(longWork);
  assert.deepEqual(await prepareTurnTodoReminder(runtime, s, catalog, true), { tools: catalog });
  assert.deepEqual(await prepareTurnTodoReminder(runtime, s, [], false), { tools: [] });
  for (const other of [
    { ...runtime, sessionStore: undefined },
    { ...runtime, getPlanEnabled: () => true },
    { ...runtime, config: { taskType: "subagent_child" } },
  ]) {
    assert.deepEqual(
      await prepareTurnTodoReminder(other as AgentRuntimeInternal, s, catalog, false),
      { tools: catalog },
    );
  }
  assert.deepEqual(s.turnRequestState.entries, []);
});

test("review is evidence-based even on tool failure, never requested in text-only or recovery steps", () => {
  const open = state(review(write("in_progress"), { ...work, success: false }));
  const notice = planTodoReminder(open, tools, false);
  assert.equal(notice?.kind, "review");
  assert.match(notice.content, /Before your final reply/);
  assert.match(notice.content, /unverified/);
  assert.match(notice.content, /Do not repeat/);
  assert.equal(planTodoReminder(open, [], false), undefined);
  assert.equal(planTodoReminder(open, tools, true), undefined);
  assert.equal(planTodoReminder({ ...open, maxTurnsWrapUpActive: true }, tools, false), undefined);
  assert.equal(
    planTodoReminder({ ...open, automationCreateLimitReached: true }, tools, false),
    undefined,
  );
});
