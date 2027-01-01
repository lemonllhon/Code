import assert from "node:assert/strict";
import test from "node:test";
import type { ModelTextRequest, SkillMetadata } from "@lcode/contracts";
import { estimateTokens } from "../../context/utils.js";
import { createRuntimeUserEntry, MessageHistoryImpl } from "../../agent/message-history.js";
import { TurnMachineImpl, type Model } from "../deps.js";
import type { AgentRuntime } from "../agent-runtime.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { ensureContextInitialized } from "./context.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { beginTurnModelRequest } from "./turn-request-projection.js";
import { buildTaskGuidance, projectTaskGuidance } from "./turn-task-guidance.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";

function skill(name: string, overrides: Partial<SkillMetadata> = {}): SkillMetadata {
  return {
    name,
    path: "fixture/SKILL.md",
    directory: "fixture",
    rootPath: "fixture",
    scope: "project",
    source: "agents",
    description: "catalog-only",
    safeToAutoLoad: true,
    frontmatterKeys: [],
    ...overrides,
  };
}

const marker = "same case fail before";

test("direct engineering requests select the check for their current action", () => {
  for (const [zh, en, check] of [
    ["帮我排查客户端崩溃。", "Please investigate the app crash.", "hypotheses"],
    ["请修复接口超时", "Fix the API timeout", marker],
    ["审查当前代码改动", "Review this diff", "static findings"],
    ["重构登录模块", "Refactor the login module", "same inputs"],
    ["新增导出按钮", "Implement a new export button", "real entry point"],
    ["验证登录功能", "Verify the login flow", "untested"],
  ]) {
    const body = buildTaskGuidance(zh)!;
    assert.ok(body.includes(check), zh);
    assert.equal(body, buildTaskGuidance(en), en);
    assert.match(body, /^Optional checks within the user's authorized scope\./);
    assert.doesNotMatch(body, /keep this investigation read-only/iu);
  }
});

test("unrelated actions, explicit limits and waiting for approval suppress the whole suggestion", () => {
  const catalog = [skill("architecture-governance"), skill("speed-up-perf")];
  const conflicts = [
    "修复 API 异常这句话翻译成英文",
    "Fix the API error translated into English",
    "审查代码这段话润色一下",
    "排查登录接口后顺便处理报错",
    "排查 API 性能问题，然后动手优化",
    "Review this module. Change it if needed.",
    "修复代码，切勿执行测试",
    "修复登录接口但不得执行测试",
    "修复接口前等我确认",
    "修复接口须征得我的允许",
    "修复代码须经用户批准",
    "Fix the API; explain first, wait for my approval",
    "Fix the bug after I give permission",
    "Fix the API pending approval",
    "Fix the API once I confirm",
  ];
  assert.deepEqual(
    conflicts.filter((query) => buildTaskGuidance(query, catalog)),
    [],
  );
  for (const query of conflicts) {
    const { runtime, state, tools } = fixture(query);
    const { messages, recordedMessages } = beginTurnModelRequest(runtime, state, false, tools);
    assert.equal(messages, recordedMessages, query);
  }
});

test("ambiguous, restricted, explicit and ordinary questions leave requests unchanged", () => {
  for (const input of [
    "你好",
    "测试一下",
    "给我讲讲这个 bug",
    "修复接口超时是什么意思",
    "帮我修复这张照片",
    "审查这份合同",
    "修复登录问题，先别改代码",
    "修复登录问题但不要测试",
    "请修复页面问题，不使用技能",
    "修复页面问题，使用工作流",
    "/verify the login flow",
    "Why did the API fail?",
    "Review a movie",
    "Fix my bicycle",
    "What is code review?",
    "Fix the API?",
    "Fix the API using $test-reliability",
    "Fix the API using a workflow",
    "Fix the API but don't run tests",
    "Fix the API without skills",
    "Test the theory",
    "Review the code and implement a new feature",
    "Fix the API " + "X".repeat(8200),
    "Translate: Fix the API",
    "Fix the API, only suggest a plan",
    "Fix the API\nDo not edit",
    "修复登录 bug 不跑测试",
    "修复登录接口的好处有哪些",
    "修复登录接口要多久",
    "请修复登录接口，先只讨论",
    "Fix the API using code-review",
    "Fix an API bug in this example prompt",
    "Fix this API, skip tests",
    "修复网络接口，使用 /verify",
    "测试网页，先不动代码",
    "Review the code with plugin://abc",
    "Review this code or fix the bug",
    "修复或审查登录接口",
    "修复登录接口，别跑测试",
    "修复登录模块，多智能体协作",
    "Review the PR with a subagent",
    "Verify the login API every day using a cron job",
  ])
    assert.equal(buildTaskGuidance(input), undefined, input);
});

test("suggest only applicable and uniquely resolvable names from the auto catalog", () => {
  const review = skill("code-review");
  const web = skill("web-gui-tester", {
    source: "plugin",
    qualifiedName: "browser-use:web-gui-tester",
  });
  const delivery = skill("verifiable-delivery", {
    source: "plugin",
    qualifiedName: "lemon-workflow:verifiable-delivery",
  });
  const catalog = [
    review,
    web,
    delivery,
    ...[
      "architecture-governance",
      "ui-design-and-responsive",
      "test-reliability",
      "dynamic-workflows",
      "speed-up-perf",
      "feature-boundary-planner",
    ].map((name) => skill(name)),
  ];
  for (const [query, skills] of [
    ["Fix the API timeout", "architecture-governance"],
    ["Fix a flaky UI test", "architecture-governance, test-reliability"],
    ["Review the PR", "code-review"],
    ["排查页面内存泄漏", "speed-up-perf"],
    ["排查应用卡顿", "speed-up-perf"],
    ["新增页面按钮", "architecture-governance, ui-design-and-responsive"],
    ["Add an API endpoint", "architecture-governance, feature-boundary-planner"],
    ["测试网页登录按钮", "browser-use:web-gui-tester"],
    ["Test the frontend", "browser-use:web-gui-tester"],
    ["验收项目", "lemon-workflow:verifiable-delivery"],
    ["Verify project acceptance criteria", "lemon-workflow:verifiable-delivery"],
  ]) {
    const body = buildTaskGuidance(query, catalog)!;
    assert.equal(body.split("Consider ")[1], skills + ".", query);
    assert.match(body, /^[ -~]{1,256}$/);
    assert.ok(!body.includes("catalog-only"));
    assert.ok(estimateTokens(body) <= 96);
  }
  const plain = buildTaskGuidance("Review the PR");
  assert.ok(plain && !plain.includes("Consider"));
  const manual = skill("code-review", { policy: { allowImplicitInvocation: false } });
  for (const invalid of [
    [review, review],
    [review, manual],
    [manual],
    [skill("code-review", { source: "plugin", qualifiedName: "not a name\n:code-review" })],
    [skill("code-review", { source: "plugin" })],
    [skill("other", { qualifiedName: "code-review" })],
  ])
    assert.equal(buildTaskGuidance("Review the PR", invalid), plain);
  assert.equal(
    buildTaskGuidance("Verify the API response", catalog),
    buildTaskGuidance("Verify the API response"),
  );
});

function fixture(query = "Fix the flaky UI test", supportsMidConversationSystem = true) {
  const entries = [createRuntimeUserEntry(query, { source: "real_user" })];
  const messageHistory = new MessageHistoryImpl();
  messageHistory.init(entries);
  const state = {
    model: {
      providerId: "fixture",
      modelId: "fixture",
      options: {},
      properties: { supportsMidConversationSystem },
    } as Model,
    modelStepCount: 0,
    turnMachine: new TurnMachineImpl(
      TurnMachineImpl.create(
        "fixture" as never,
        1,
        query,
        "fixture" as never,
        "fixture" as never,
      ).start(),
    ),
    turnRequestState: { entries, outputTokenContinuationCount: 0 },
    turnRecallQuery: query,
    userMessageId: "first",
    currentUserMessageId: "first",
  } as RegularTurnLoopState;
  const runtime = {
    config: { subagents: { enabled: false } },
    getPlanEnabled: () => false,
    messageHistory,
    skillLoadOutcome: { skills: [skill("architecture-governance"), skill("test-reliability")] },
  } as AgentRuntimeInternal;
  return { state, runtime, tools: [{ name: "Read" }, { name: "Skill" }] };
}

test("zero-tool guidance is append-only, deduplicated and excluded from accepted history", () => {
  for (const mid of [true, false]) {
    const { runtime, state } = fixture("Describe the result", mid);
    runtime.config.subagents = { enabled: true };
    const initialMachine = state.turnMachine;
    const canonical = [...runtime.messageHistory.borrowReadOnlyRuntimeEntries()];
    const first = beginTurnModelRequest(runtime, state, false, []);
    const last = first.requestEntries.at(-1);
    assert.ok(last?.kind === "attachment");
    assert.equal(last.metadata.source, "zero_tool_turn");
    assert.match(JSON.stringify(first.messages), /All tools are disabled in this turn/);
    assert.doesNotMatch(JSON.stringify(first.messages), /Specialist role team/);
    assert.doesNotMatch(JSON.stringify(first.recordedMessages), /All tools are disabled/);
    state.turnMachine = initialMachine;
    const retry = beginTurnModelRequest(runtime, state, false, []);
    assert.deepEqual(retry.messages, first.messages);
    assert.deepEqual(runtime.messageHistory.borrowReadOnlyRuntimeEntries(), canonical);
  }
});

test("zero-tool guidance skips final synthesis", () => {
  const { runtime, state } = fixture();
  state.maxTurnsWrapUpActive = true;
  const request = beginTurnModelRequest(runtime, state, false, []);
  assert.doesNotMatch(JSON.stringify(request.messages), /All tools are disabled/);
});

test("request-only projection preserves ordinary requests and bounds real serialized overhead", (t) => {
  for (const mid of [true, false]) {
    for (const query of ["What is a flaky test?", "Fix the flaky UI test"]) {
      const { runtime, state, tools } = fixture(query, mid);
      const { messages, recordedMessages } = beginTurnModelRequest(runtime, state, false, tools);
      const before = JSON.stringify({ messages: recordedMessages, tools });
      const after = JSON.stringify({ messages, tools });
      if (!query.startsWith("Fix")) {
        assert.equal(after, before);
        continue;
      }
      assert.ok(after.includes(marker) && !before.includes(marker));
      const deltaBytes = Buffer.byteLength(after) - Buffer.byteLength(before);
      const deltaTokens = estimateTokens(after) - estimateTokens(before);
      t.diagnostic(JSON.stringify({ mid, deltaBytes, deltaTokens }));
      assert.ok(deltaBytes > 0 && deltaBytes <= 384);
      assert.ok(deltaTokens > 0 && deltaTokens <= 112);
    }
  }
});

test("steering, compact, restricted turns and child sessions must not inherit an earlier hint", () => {
  const { runtime, state, tools } = fixture();
  const raw = state.turnRequestState.entries;
  for (const patch of [
    { automationId: "automation" },
    { backgroundSubagentResultConsumed: true },
    { workflowResultConsumed: true },
    { capabilityExposureExcluded: true },
    { modelStepCount: 1 },
    { turnRecallQuery: undefined },
    { currentUserMessageId: "steer" },
  ])
    assert.equal(
      projectTaskGuidance(runtime, { ...state, ...patch } as RegularTurnLoopState, tools),
      raw,
    );
  for (const config of [
    { systemPrompt: "custom" },
    { parentSessionId: "parent" },
    { taskType: "workflow_child" },
    { workflowActor: {} },
  ])
    assert.equal(
      projectTaskGuidance({ ...runtime, config } as AgentRuntimeInternal, state, tools),
      raw,
    );
  assert.equal(projectTaskGuidance({ ...runtime, getPlanEnabled: () => true }, state, tools), raw);
  assert.equal(projectTaskGuidance(runtime, state, []), raw);
  const initial = projectTaskGuidance(runtime, state, tools);
  assert.equal(initial.length, raw.length + 1);
  state.modelStepCount++;
  assert.equal(projectTaskGuidance(runtime, state, tools)[1], initial[1]);
  assert.equal(projectTaskGuidance(runtime, state, [{ name: "Read" }]), raw);
  assert.equal(
    projectTaskGuidance(runtime, { ...state, currentUserMessageId: "steer" as never }, tools),
    raw,
  );
  const replaced = [createRuntimeUserEntry("compacted", { source: "real_user" })];
  state.turnRequestState.entries = replaced;
  assert.equal(projectTaskGuidance(runtime, state, tools), replaced);
});

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const) {
  test(`${deliveryKind} projects one task check only on matching requests`, async (t) => {
    let catalog = [skill("test-reliability"), skill("dynamic-workflows")];
    let loads = 0;
    const { model, runtime, storedEvents } = createMockRuntime(
      {
        mode: "yolo",
        clientMode: deliveryKind,
        deliveryKind,
        toolAllowlist: ["Read", "Skill"],
        modelStreaming: "off",
      },
      undefined,
      undefined,
      {
        skillPort: {
          discoverSkills: async () => ({
            skills: catalog,
            diagnostics: [],
            totalDiscovered: catalog.length,
          }),
          loadSkill: async () => {
            loads++;
            throw new Error("unexpected skill load");
          },
        },
      },
    );
    runtime.ensureContextInitialized = ensureContextInitialized;
    t.after(() => (runtime as unknown as AgentRuntime).closeBrowserSession());
    const requests: ModelTextRequest[] = [];
    model.generateText = async (request) => {
      requests.push(request);
      if (requests.length === 1)
        return {
          text: "",
          finishReason: "tool-calls",
          usage: {},
          toolCalls: [{ id: "fixture", name: "Read", input: {} }],
        };
      return { text: "Done", finishReason: "stop", usage: {} };
    };

    await runtime.executeTurn("修复登录接口并发测试偶发超时的问题");
    assert.equal(requests.length, 2);
    for (const request of requests) {
      const text = JSON.stringify(request.messages);
      assert.equal(text.split(marker).length, 2);
      assert.ok(text.includes("Consider test-reliability."));
      assert.ok(request.tools?.some((tool) => tool.name === "Skill"));
    }
    assert.ok(
      !JSON.stringify(runtime.messageHistory.borrowReadOnlyRuntimeEntries()).includes(marker),
    );
    assert.ok(!JSON.stringify(storedEvents).includes(marker));

    await runtime.executeTurn("What does the login API do?");
    assert.ok(!JSON.stringify(requests[2].messages).includes(marker));
    assert.deepEqual(requests[0].tools, requests[2].tools);
    assert.deepEqual(requests[0].messages[0], requests[2].messages[0]);

    catalog = [skill("test-reliability", { policy: { allowImplicitInvocation: false } })];
    await runtime.executeTurn("Fix the flaky login API test");
    const hidden = JSON.stringify(requests[3].messages);
    assert.ok(hidden.includes(marker));
    assert.ok(!hidden.includes("test-reliability"));
    catalog = [skill("test-reliability")];
    await runtime.executeTurn("Fix the flaky login API test", undefined, {
      toolDisallowlist: ["Skill"],
    });
    const restricted = requests[4];
    assert.ok(!restricted.tools?.some((tool) => tool.name === "Skill"));
    assert.ok(!JSON.stringify(restricted.messages).includes("Consider test-reliability."));
    await runtime.executeTurn("Fix the login API timeout", undefined, {
      inputVisibility: "model-only",
    });
    assert.ok(!JSON.stringify(requests[5].messages).includes(marker));
    assert.equal(requests.length, 6);
    assert.equal(loads, 0);
  });
}
