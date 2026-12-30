import assert from "node:assert/strict";
import test from "node:test";
import {
  createTurnId,
  createSessionId,
  createTraceId,
  type ModelTextRequest,
  type SkillMetadata,
  type SkillPort,
  type PendingTurnInput,
} from "@lcode/contracts";
import { restrictManualSkillPort } from "../../tool/manual-skill-policy.js";
import { collectManualSkillReferences, turnToolAccess } from "./turn-skill-access.js";
import { drainInlineGuideForNextRequest } from "./turn-guide-drain.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import { shouldExecuteToolDuringStream } from "./streaming-tool-execution.js";
import type { AgentRuntime } from "../agent-runtime.js";
import type { ExecuteTurnOptions } from "../types.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { ensureContextInitialized } from "./context.js";

const manual: SkillMetadata = {
  name: "notes",
  description: "Example skill",
  path: "/project/notes/SKILL.md",
  rootPath: "/project",
  directory: "/project/notes",
  source: "agents",
  scope: "project",
  safeToAutoLoad: true,
  frontmatterKeys: [],
  policy: { allowImplicitInvocation: false },
};

for (const [deliveryKind, modelStreaming, fork] of [
  ["desktop-continuous", "off", false],
  ["web-remote-replayable", "on", false],
  ["desktop-continuous", "off", true],
] as const) {
  test(`${deliveryKind} ${fork ? "fork" : "main"} guards manual skill loads in model tools on each turn`, async (t) => {
    const loads: string[] = [];
    let selected = manual;
    const { runtime, model, storedEvents } = createMockRuntime(
      {
        mode: "yolo",
        ...(fork ? { taskType: "fork" as const, parentSessionId: createSessionId() } : {}),
        toolAllowlist: ["Skill"],
        clientMode: deliveryKind,
        deliveryKind,
        modelStreaming,
        streamingToolExecution: modelStreaming === "on" ? "readOnly" : "off",
      },
      undefined,
      undefined,
      {
        skillPort: {
          discoverSkills: async () => ({ skills: [selected], diagnostics: [], totalDiscovered: 1 }),
          loadSkill: async (request) => {
            loads.push(request.name);
            return {
              metadata: selected,
              content: "PRIVATE_SKILL_BODY",
              baseDirectory: selected.directory,
              bytesRead: 100,
              sizeBytes: 100,
              truncated: false,
            };
          },
        },
      },
    );
    runtime.ensureContextInitialized = ensureContextInitialized;
    if (modelStreaming === "on") {
      // 当前 Skill 属于 session 域，默认走流结束后的执行器。测试中仅调整域，确实覆盖流中执行分支。
      const entry = runtime.registry.get("Skill")!;
      runtime.registry.register(
        {
          ...entry,
          metadata: { ...entry.metadata, sideEffectScope: "none" },
          permission: { ...entry.permission!, sideEffectScope: "none" },
        },
        { silentDuplicateWarning: true },
      );
      assert.ok(
        shouldExecuteToolDuringStream(runtime, {
          name: "Skill",
          id: "test",
          input: { skill: "notes" },
        }),
      );
    }
    t.after(() => (runtime as unknown as AgentRuntime).closeBrowserSession());
    let id = 0;
    let queued = false;
    let received: string | undefined;
    function next(request: ModelTextRequest) {
      const callId = "load-" + id;
      if (queued) {
        queued = false;
        return {
          text: "",
          finishReason: "tool-calls" as const,
          usage: {},
          toolCalls: [{ id: callId, name: "Skill", input: { skill: "notes" } }],
        };
      }
      const reply = request.messages.findLast((m) => m.role === "tool" && m.toolCallId === callId);
      if (reply) received = JSON.stringify(reply.content);
      return { text: "Done", finishReason: "stop" as const, usage: {} };
    }
    model.generateText = async (request) => next(request);
    model.streamText = async function* (request) {
      const result = next(request);
      for (const toolCall of result.toolCalls ?? []) yield { type: "tool_call", toolCall };
      if (result.text) yield { type: "text_delta", text: result.text };
      yield { type: "finish", finishReason: result.finishReason, usage: result.usage };
    };
    async function invoke(
      input: string,
      allowed: boolean,
      displayInput?: string,
      options?: ExecuteTurnOptions,
    ) {
      const count = loads.length;
      id++;
      queued = true;
      received = undefined;
      await runtime.executeTurn(input, undefined, displayInput ? { displayInput } : options);
      assert.equal(loads.length, count + Number(allowed), input);
      assert.ok(received, input);
      assert.equal(String(received).includes("PRIVATE_SKILL_BODY"), allowed, input);
      if (!allowed) assert.match(String(received), /explicit user reference/i);
    }
    await invoke("summarize my notes", false);
    if (modelStreaming === "on") assert.match(JSON.stringify(storedEvents), /during_stream/);
    await invoke("$notes", true);
    await invoke("$notes", false, undefined, { inputPresentation: "subagent_reply" });
    await invoke("$notes", false, undefined, { inputVisibility: "model-only" });
    await invoke("go $notes", false, undefined, { epilogueStart: 2 });
    await invoke("Use $notes.", true);
    await invoke("Discuss $notes: please", true);
    await invoke("Use $notes:unknown.", false);
    await invoke("continue", false);
    await invoke("[$notes](/project/notes/SKILL.md) go", true);
    await invoke("[$notes](/other/notes/SKILL.md) go", false);
    await invoke("/notes today", true);
    await invoke("/skill notes today", true);
    const cliExpansion =
      "Use the skill named `notes` for this turn.\nFirst call the `Skill` tool with name `notes` before doing the task.\nAfter the skill content is loaded, follow its instructions and continue.\n\nUser request:\ntoday";
    await invoke(cliExpansion, true, "/skill notes today");
    await invoke(cliExpansion, false, "/skill other today");
    await invoke(cliExpansion, false);
    await invoke("[$other](/project/notes/SKILL.md) /notes-extra", false);
    await invoke(
      "Run custom command /review.\nCommand source: project/agents.\nRequired skills: `notes`.\nBefore following the command body, call the Skill tool for `notes`.\n\n$notes",
      false,
    );
    await invoke(
      "Run custom command /review.\nCommand source: project/agents.\nRequired skills: `notes`.\nBefore following the command body, call the Skill tool for `notes`.\n\nReview",
      true,
      "/review",
    );
    await invoke(
      "Run custom command /review.\nCommand source: project/agents.\n\n$notes",
      false,
      "/review",
    );
    await invoke(
      "Run custom command /review.\nCommand source: project/agents.\nRequired skills: `notes`.\nBefore following the command body, call the Skill tool for `notes`.\n\nReview",
      false,
      "/other",
    );
    selected = { ...manual, policy: { allowImplicitInvocation: true } };
    await invoke("summarize notes", true);
    selected = { ...manual, policy: { allowImplicitInvocation: false, onDemand: true } };
    await invoke("summarize notes", true);
  });
}

test("only explicit user tokens and bound links count, separate from examples, paths and command text", () => {
  assert.deepEqual(collectManualSkillReferences("/skill p:notes $other", "ignored $body"), [
    { name: "p:notes" },
    { name: "other" },
  ]);
  assert.deepEqual(collectManualSkillReferences("/skill"), []);
  assert.deepEqual(collectManualSkillReferences("Code `` $notes `` and ` /next `"), []);
  assert.deepEqual(collectManualSkillReferences("$p:notes，/next $another"), [
    { name: "p:notes" },
    { name: "next" },
    { name: "another" },
  ]);
  assert.deepEqual(collectManualSkillReferences("[$notes](<C:\\\\My Notes\\\\SKILL.md>)"), [
    { name: "notes", path: "C:\\My Notes\\SKILL.md" },
  ]);
  assert.deepEqual(
    collectManualSkillReferences("Use $example. Discuss $example: please. $plugin:x.y."),
    [{ name: "example" }, { name: "example" }, { name: "plugin:x.y" }],
  );
  const windowsPath = "C:/Program Files (x86)/notes/SKILL.md";
  assert.deepEqual(collectManualSkillReferences("[$notes](" + windowsPath + ")"), [
    { name: "notes", path: windowsPath },
  ]);
  assert.deepEqual(
    collectManualSkillReferences(
      "notes [notes](/a/notes/SKILL.md) $a/notes /notes/other https://x/notes `$notes`\n> $notes\n~~~\n/notes\n~~~",
    ),
    [],
  );
  const expanded =
    "Run custom command /run.\nCommand source: project/agents.\nRequired skills: `p:notes`, `next`.\nBefore following the command body, call the Skill tool for `p:notes`, `next`.\n\n$body";
  assert.deepEqual(collectManualSkillReferences("/run $arg", expanded), [
    { name: "p:notes" },
    { name: "next" },
    { name: "arg" },
  ]);
  assert.deepEqual(collectManualSkillReferences("/run", expanded.replace("next", "other")), []);
});

test("manual policy rechecks changed results, retains query options and prevents sibling aliases", async () => {
  let result = { ...manual, qualifiedName: "plugin:notes" };
  const request = { name: "notes", workingDirectory: "." };
  const query = { workingDirectory: ".", includeSearchCategories: true };
  const options = { signal: new AbortController().signal };
  const port: SkillPort = {
    discoverSkills: async (req, opts) => {
      assert.equal(req, query);
      assert.equal(opts, options);
      return { skills: [result], diagnostics: [], totalDiscovered: 1 };
    },
    loadSkill: async () => ({
      metadata: result,
      content: "PRIVATE_SKILL_BODY",
      sizeBytes: 1,
      bytesRead: 1,
      truncated: false,
      baseDirectory: result.directory,
    }),
  };
  assert.equal(restrictManualSkillPort(port, undefined), port);
  const guard = (input: string, catalog: SkillMetadata[]) =>
    restrictManualSkillPort(port, { references: collectManualSkillReferences(input), catalog })!;
  await guard("", []).discoverSkills(query, options);
  await assert.rejects(
    guard("", [{ ...manual, policy: { allowImplicitInvocation: true } }]).loadSkill(request),
    /explicit user reference/i,
  );
  const named = { ...request, name: "plugin:notes" };
  await guard("$notes", [result]).loadSkill(named);
  const catalog = [result, { ...manual, path: "/user/notes/SKILL.md" }];
  await assert.rejects(guard("$notes", catalog).loadSkill(named), /explicit user reference/i);
  await guard("$plugin:notes", catalog).loadSkill(named);
  const pathBound = guard("[$notes](/project/notes/SKILL.md)", catalog);
  await pathBound.loadSkill(request);
  result = { ...result, path: "/user/notes/SKILL.md" };
  await assert.rejects(pathBound.loadSkill(request), /explicit user reference/i);
  for (const policy of [
    { allowImplicitInvocation: true },
    { allowImplicitInvocation: false, onDemand: true },
  ]) {
    result = { ...result, policy };
    await assert.rejects(pathBound.loadSkill(request), /explicit user reference/i);
    await assert.rejects(
      guard("[$notes](/project/notes/SKILL.md)", [result]).loadSkill(request),
      /explicit user reference/i,
    );
    await assert.rejects(
      guard("[$team:notes](/project/notes/SKILL.md)", [result]).loadSkill(request),
      /explicit user reference/i,
    );
    await guard("", [result]).loadSkill(request);
  }
});

test("a guide replaces previous references, while synthetic and approval feedback cannot self-authorize", async (t) => {
  const { runtime } = createMockRuntime();
  t.after(() => (runtime as unknown as AgentRuntime).closeBrowserSession());
  const turnId = createTurnId();
  const traceContext = { traceId: createTraceId() };
  const activeTurn = (runtime.activeTurn = {
    kind: "regular",
    steerable: true,
    goalStateChangeReminderDeferralOpen: false,
    pendingInputs: [] as PendingTurnInput[],
    turnId,
    traceContext,
  } as const);
  runtime.messageHistory.init("System prompt");
  const state = {
    activeTurn,
    turnTraceContext: traceContext,
    modelSelectionScope: "execution",
    turnRequestState: { entries: [] },
    events: [],
    manualSkillReferences: [{ name: "old" }],
  } as unknown as RegularTurnLoopState;
  let count = 0;
  async function consume(input: string, override: Partial<PendingTurnInput>, expected: string[]) {
    activeTurn.pendingInputs.push({
      id: String(++count),
      input,
      inputPresentation: "user_steer",
      delivery: "guide",
      turnId,
      queuedAt: new Date(),
      traceId: traceContext.traceId,
      ...override,
    });
    assert.equal(await drainInlineGuideForNextRequest(runtime, state), true);
    assert.deepEqual(
      turnToolAccess(runtime, state).manualSkillPolicy?.references,
      expected.map((name) => ({ name })),
    );
  }
  await consume("$notes", {}, ["notes"]);
  const expanded =
    "Run custom command /review.\nCommand source: project/agents.\nRequired skills: `notes`.\nBefore following the command body, call the Skill tool for `notes`.\n\n$body";
  await consume(expanded, {}, []);
  await consume(
    expanded,
    {
      intent: {
        kind: "sendText",
        text: "/review",
        admittedDelivery: "guide",
        requestedDelivery: "guide",
        admissionSeq: 1,
        admittedAt: Date.now(),
        sourceCommandId: "cmd",
        queueItemId: "queue",
        clientId: "user",
      },
    },
    ["notes"],
  );
  await consume("keep going", {}, []);
  await consume("$notes", { source: "plan_approval_feedback" }, []);
  await consume("$notes", { inputPresentation: "subagent_reply_steer" }, []);
  await consume("$notes", { inputPresentation: "coordinator_steer" }, []);
  await consume("$notes", { inputPresentation: undefined }, []);
  await consume("$notes", {}, ["notes"]);
  state.automationId = "job";
  assert.deepEqual(turnToolAccess(runtime, state).manualSkillPolicy?.references, []);
});
