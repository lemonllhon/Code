import assert from "node:assert/strict";
import test from "node:test";
import {
  createRuntimeUserEntry,
  createRuntimeToolResultEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import { bashToolEntry } from "../../tool/handlers/bash.js";
import { createMessageId } from "../deps.js";
import type { AgentRuntime } from "../agent-runtime.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { projectTaskGuidance } from "./turn-task-guidance.js";
import { observeTaskResults } from "./turn-task-feedback.js";

const bash = (exitCode?: number, extra: Record<string, unknown> = {}) => ({
  toolName: "Bash",
  success: true,
  output: { stdout: "opaque-output", stderr: "", interrupted: false, exitCode, ...extra },
});
const mutation = {
  toolName: "Edit",
  success: true,
  output: {},
  fileMutation: { path: "private-file", workspaceKey: "private-root" },
};
function fixture(query = "Fix the API") {
  const runtime = { config: {}, getPlanEnabled: () => false } as AgentRuntimeInternal;
  const raw: RuntimeMessageEntry[] = [createRuntimeUserEntry(query, { source: "real_user" })];
  const userMessageId = createMessageId();
  const initial: Partial<RegularTurnLoopState> = {
    turnRequestState: { entries: raw, branchGeneration: 0, outputTokenContinuationCount: 0 },
    turnRecallQuery: query,
    userMessageId,
    currentUserMessageId: userMessageId,
    modelStepCount: 0,
  };
  const state = initial as RegularTurnLoopState;
  const tools = [{ name: "Bash" }];
  const project = () => projectTaskGuidance(runtime, state, tools);
  const add = (...batch: Parameters<typeof observeTaskResults>[1]) => {
    for (const result of batch)
      raw.push(createRuntimeToolResultEntry(String(raw.length), result.toolName, "fixture", false));
    observeTaskResults(state, batch);
    return JSON.stringify(project());
  };
  project();
  state.modelStepCount++;
  return { project, add, raw, state };
}

test("tool checks are anchored after complete batches and invisible to storage, steering and compaction", () => {
  const { project, raw, add, state } = fixture();
  assert.doesNotMatch(add(bash(0)), /exit alone/);
  assert.doesNotMatch(add({ toolName: "Edit", success: false, output: {} }), /affected path/);
  const changes = add(mutation);
  assert.match(changes, /affected path/);
  assert.equal(changes, JSON.stringify(project()));
  const first = add(bash(1), bash(2));
  assert.match(first, /nonzero/);
  assert.doesNotMatch(first, /Two command batches/);
  const projected = project();
  assert.equal(projected.at(-2), raw.at(-1));
  assert.equal(projected.at(-3), raw.at(-2));
  add({ toolName: "Read", success: false, output: {} });
  assert.match(add(bash(1)), /Two command batches/);
  add(bash(2));
  add(bash(0));
  const final = add(bash(0));
  for (const phrase of ["affected path", "A command returned", "Two command batches", "exit alone"])
    assert.equal(final.split(phrase).length, 2, phrase);
  assert.doesNotMatch(JSON.stringify(raw), /affected path|nonzero|exit alone/);
  assert.doesNotMatch(final, /opaque-output/);
  state.currentUserMessageId = createMessageId();
  assert.equal(project(), raw);
  state.currentUserMessageId = state.userMessageId;
  raw.splice(1);
  assert.equal(project().length, 2);
  raw.shift();
  assert.equal(project(), raw);
});

test("cancel, missing evidence, denial and successful commands cannot be counted as successive failures", () => {
  for (const item of [
    bash(0),
    bash(),
    bash(1, { interrupted: true }),
    bash(1, { status: "backgrounded" }),
    bash(1, { cancelled: true }),
    bash(1, { timedOut: true }),
    { toolName: "Bash", success: false, output: "denied" },
  ]) {
    const { add } = fixture();
    add(bash(1));
    const result = add(item);
    if (typeof item.output !== "string" && item.output.exitCode !== 0)
      assert.match(result, /unverified/);
    assert.doesNotMatch(add(bash(1)), /Two command batches/);
  }
});

test("batch receipts distinguish individual failures from partial or invalid success", () => {
  const job = {
    command: "not-projectable",
    durationMs: 5,
    stdout: "",
    stderr: "",
    truncated: false,
  };
  const batch = {
    toolName: "BashBatch",
    success: true,
    output: {
      status: "partial_failure",
      durationMs: 10,
      budgetBytes: 1,
      totalOutputBytes: 0,
      truncated: false,
      succeededJobs: 1,
      failedJobs: 1,
      skippedJobs: 0,
      totalJobs: 2,
      jobs: [
        { ...job, id: "first", status: "completed", exitCode: 0 },
        { ...job, id: "second", status: "failed", exitCode: 1 },
      ],
    },
  };
  const { add } = fixture();
  assert.match(add(batch), /nonzero/);
  assert.match(add(batch), /Two command batches/);
  const partial = add({
    ...batch,
    output: { ...batch.output, status: "completed", jobs: batch.output.jobs.slice(0, 1) },
  });
  assert.match(partial, /unverified/);
  assert.doesNotMatch(partial, /exit alone|not-projectable/);
});

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(
    deliveryKind + " projects real tool feedback only on subsequent matching steps",
    async (t) => {
      const { runtime, model, storedEvents } = createMockRuntime({
        mode: "yolo",
        clientMode: deliveryKind,
        deliveryKind,
        toolAllowlist: ["Bash"],
        modelStreaming: "off",
      });
      t.after(() => (runtime as unknown as AgentRuntime).closeBrowserSession());
      runtime.registry.register({
        ...bashToolEntry,
        handler: async () => bash(1, { status: "failed" }).output,
      });
      const inputs: string[] = [];
      model.generateText = async (request) => {
        inputs.push(JSON.stringify(request.messages));
        if (inputs.length < 3)
          return {
            text: "",
            finishReason: "tool-calls",
            usage: {},
            toolCalls: [
              {
                id: "cmd" + inputs.length,
                name: "Bash",
                input: { command: "fixture-" + inputs.length },
              },
            ],
          };
        return { text: "Done", finishReason: "stop", usage: {} };
      };
      await runtime.executeTurn("修复登录报错并补测试");
      assert.equal(inputs.length, 3);
      assert.doesNotMatch(inputs[0], /nonzero/);
      assert.match(inputs[1], /nonzero/);
      assert.match(inputs[2], /Two command batches/);
      assert.doesNotMatch(JSON.stringify(storedEvents), /Two command batches/);
      assert.doesNotMatch(
        JSON.stringify(runtime.messageHistory.borrowReadOnlyRuntimeEntries()),
        /Two command batches/,
      );
      await runtime.executeTurn("你好");
      assert.doesNotMatch(inputs[3], /Two command batches/);
    },
  );
}

test("unclassified turns wait for committed work and do not inherit old command failures", () => {
  for (const toolName of ["Edit", "Write", "ApplyPatch"]) {
    const { add, raw, project, state } = fixture("照刚才说的继续吧");
    assert.equal(project(), raw);
    add(bash(1), bash(1));
    add(bash(1));
    add({ toolName, success: true, output: { fileMutation: mutation.fileMutation } });
    add({ ...mutation, toolName, success: false });
    add({ ...mutation, toolName, output: { isError: true } });
    add({ ...mutation, toolName: "Read" });
    assert.equal(project(), raw);
    const projected = add({ ...mutation, toolName });
    assert.match(projected, /affected path/);
    assert.doesNotMatch(projected, /private-file|private-root|nonzero|Optional checks/);
    assert.equal(add(mutation).split("affected path").length, 2);
    assert.doesNotMatch(add(bash(1)), /Two command batches/);
    assert.match(add(bash(1)), /Two command batches/);
    assert.match(add(bash(0)), /exit alone/);
    state.todoReview = { checkpoint: "active" } as NonNullable<RegularTurnLoopState["todoReview"]>;
    assert.equal(project(), raw);
    state.todoReview = undefined;
    assert.match(JSON.stringify(project()), /affected path/);
    state.currentUserMessageId = createMessageId();
    assert.equal(project(), raw);
    state.currentUserMessageId = state.userMessageId;
    raw.shift();
    assert.equal(project(), raw);
  }
});

test("explicit limits, conversations and control instructions cannot opt in via a tool receipt", () => {
  for (const query of [
    "移除这个模型有风险么",
    "不移除这个模型",
    "这类模型不该移除",
    "这个模型已经被移除了",
    "刚才已把模型改为新版",
    "能移除这个模型么",
    "过滤掉模型的流程",
    "检查一下模型有没有被移除",
    "只读检查",
    "你先别动，等我确认",
    "不要做任何修改",
    "先解释一下改动",
    "怎么调整模型",
    "移除模型会有什么影响",
    "先不移除模型",
    "你好",
    "换成新接口吗",
    "讲讲上次的改动",
    "/verify this task",
    "Use a workflow",
    "按计划先讨论",
    "Only inspect the code",
    "What changed?",
    "Wait for approval",
    "Explain the old implementation",
    "Review the code and implement a new feature",
  ]) {
    const { add, project, raw } = fixture(query);
    add(mutation);
    add(bash(1));
    assert.equal(project(), raw, query);
  }
});
