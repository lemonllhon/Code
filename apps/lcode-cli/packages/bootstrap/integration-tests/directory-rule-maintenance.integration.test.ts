import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LCODE_PROMPT_LIBRARY_FILE_ENV } from "@lcode/shared";
import { createNodeFileSystemAdapter } from "@lcode/adapters/fs";
import { createNodeContextSourceAdapter } from "@lcode/adapters/context";
import { createMockRuntime } from "../../core/src/runtime/methods/lint-runtime-fixture.js";
import { ensureContextInitialized } from "../../core/src/runtime/methods/context.js";
import { executeTurnCommand } from "../../core/src/runtime/methods/turn.js";

import { createInputFacade } from "../src/app/input-facade.js";
import { resolveLCodeBuiltinPromptCommand } from "../src/builtin-prompt-command.js";
import { listProtocolSlashCommands } from "../src/lcode-protocol/slash-commands.js";
import { SessionEventType, type TurnStartedPayload } from "@lcode/contracts";
import type { AgentRuntime } from "@lcode/core";

function createRuleFacade(runtime: ReturnType<typeof createMockRuntime>["runtime"], root: string) {
  return createInputFacade({
    runtime: runtime as unknown as AgentRuntime,
    sessionId: runtime.sessionId,
    traceContext: runtime.rootTraceContext,
    logger: {
      debug() {},
      info() {},
      warn() {},
      error() {},
      child() {
        return this;
      },
    },
    prepareUserExecutionBoundary: async () => {},
    customCommandPromptResolver: async (text) =>
      resolveLCodeBuiltinPromptCommand(text, { workingDirectory: root }),
  });
}

for (const [args, scope, target] of [
  ["检查项目设置", "检查项目设置", "projectSettings"],
  ["总结这次会话的经验", "总结这次会话的经验", undefined],
  ["--review 个人规则", "个人规则", "personalRule"],
] as const) {
  test(`learn delivers a read-only scope to the model and preserves the original input: ${args}`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-learn-review-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const calls: unknown[] = [];
    const { runtime, model, storedEvents } = createMockRuntime(
      { workingDirectory: root, toolAllowlist: ["ManagePromptConfig"] },
      undefined,
      undefined,
      {
        projectPromptConfig: async (input) => {
          calls.push(input);
          return { revision: "fixture-revision", snapshot: {} };
        },
      },
    );
    const app = createRuleFacade(runtime, root);
    const user = "/learn " + args;
    const prior = "本项目发布前都要核对清单。";
    if (!target) await app.submitPrompt(prior);
    const requests: string[] = [];
    model.streamText = async function* (request) {
      requests.push(JSON.stringify(request.messages));
      if (target && requests.length === 1) {
        yield {
          type: "tool_call",
          toolCall: {
            id: "inspect-config",
            name: "ManagePromptConfig",
            input: { action: "inspect", target },
          },
        };
        yield { type: "finish", finishReason: "tool-calls", usage: {} };
        return;
      }
      yield { type: "text_delta", text: "已核对，等待用户选择。" };
      yield { type: "finish", finishReason: "stop", usage: {} };
    };
    await app.submitPrompt(user);
    // 会话历史原文正确并不代表模型收到了范围，须分别核对两条链路。
    assert.deepEqual(
      storedEvents
        .filter((e) => e.type === SessionEventType.TurnStarted)
        .map((e) => (e.payload as TurnStartedPayload).input),
      target ? [user] : [prior, user],
    );
    assert.ok(requests[0]?.includes("Review scope:\\n" + scope), "missing review scope: " + scope);
    assert.match(requests[0]!, /wait for the user to select/);
    if (!target) assert.ok(requests[0]!.includes(prior));
    assert.deepEqual(calls, target ? [{ action: "inspect", target }] : []);
    if (target) assert.match(requests[1]!, /fixture-revision/);
    assert.deepEqual(await readdir(root), []);
  });
}

for (const input of [
  "Remember this project rule for future releases: validate both manifests before publishing.",
  "/learn Validate both manifests before publishing.",
  "保存第 1 条到项目根目录",
])
  test(`a rule is saved and delivered to an independent next chat: ${input}`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "rule-roundtrip-"));
    const previous = process.env[LCODE_PROMPT_LIBRARY_FILE_ENV];
    process.env[LCODE_PROMPT_LIBRARY_FILE_ENV] = join(root, "profile", "library.json");
    t.after(async () => {
      if (previous === undefined) delete process.env[LCODE_PROMPT_LIBRARY_FILE_ENV];
      else process.env[LCODE_PROMPT_LIBRARY_FILE_ENV] = previous;
      await rm(root, { recursive: true, force: true });
    });
    const deps = {
      fileSystemPort: createNodeFileSystemAdapter(),
      contextSourcePort: createNodeContextSourceAdapter({ env: { HOME: root, USERPROFILE: root } }),
    };
    const config = {
      workingDirectory: root,
      userInstructions: { workingDirectory: root },
      mode: "yolo" as const,
      toolAllowlist: ["Write"],
    };
    const { runtime, model, storedEvents } = createMockRuntime(config, undefined, undefined, deps);
    runtime.ensureContextInitialized = ensureContextInitialized;
    const path = join(root, "AGENTS.md");
    const content = "- Validate both manifests before publishing.";
    const learn = input.startsWith("/learn");
    const selection = input.startsWith("保存第");
    const app = createRuleFacade(runtime, root);
    const priorInputs: string[] = [];
    if (selection) {
      priorInputs.push("本仓库发布前都应核对两个清单。");
      await app.submitPrompt(priorInputs[0]!);
    }
    if (learn || selection) {
      const catalog = await listProtocolSlashCommands({
        workingDirectory: root,
        homeDirectory: root,
        skipUserConfig: true,
      });
      assert.deepEqual(
        catalog.filter((entry) => entry.name === "learn").map((entry) => entry.source),
        ["builtin"],
      );
      model.streamText = async function* (request) {
        assert.match(JSON.stringify(request.messages), /wait for the user to select/);
        if (selection)
          assert.match(JSON.stringify(request.messages), /本仓库发布前都应核对两个清单/);
        yield {
          type: "text_delta",
          text: "1. Validate both manifests before publishing. Target: AGENTS.md",
        };
        yield { type: "finish", finishReason: "stop", usage: {} };
      };
      priorInputs.push("/learn 整理候选规则");
      await app.submitPrompt("/learn 整理候选规则");
      await assert.rejects(readFile(path), { code: "ENOENT" });
    }
    let asked = false;
    model.streamText = async function* (request) {
      if (!asked) {
        asked = true;
        assert.match(JSON.stringify(request), /maintain its AGENTS.md/);
        if (selection) {
          assert.match(JSON.stringify(request.messages), /1\. Validate both manifests/);
          assert.match(JSON.stringify(request.messages), /保存第 1 条到项目根目录/);
        }
        const system = request.messages
          .filter((m) => m.role === "system")
          .map((m) => m.content)
          .join("\n");
        if (learn) {
          assert.match(JSON.stringify(request.messages), /Requested rule or scope/);
          assert.match(system, /\/learn[^\n]*ManagePromptConfig/);
        } else {
          assert.match(system, /ordinary conversation[^.]*\/combination-rule/i);
        }
        yield {
          type: "tool_call",
          toolCall: { id: "save-rule", name: "Write", input: { file_path: path, content } },
        };
        yield { type: "finish", finishReason: "tool-calls", usage: {} };
        return;
      }
      yield { type: "text_delta", text: "Saved." };
      yield { type: "finish", finishReason: "stop", usage: {} };
    };
    const admission = await app.sendInput(input);
    assert.equal(admission.kind, "started_turn");
    if (admission.kind === "started_turn") await admission.completion;
    assert.deepEqual(
      storedEvents
        .filter((event) => event.type === SessionEventType.TurnStarted)
        .map((event) => (event.payload as TurnStartedPayload).input),
      [...priorInputs, input],
    );
    assert.equal(await readFile(path, "utf8"), content);
    const next = createMockRuntime(config, undefined, undefined, deps);
    next.runtime.ensureContextInitialized = ensureContextInitialized;
    let seen = false;
    next.model.streamText = async function* (request) {
      assert.match(JSON.stringify(request.messages), /Validate both manifests before publishing/);
      seen = true;
      yield { type: "text_delta", text: "Understood." };
      yield { type: "finish", finishReason: "stop", usage: {} };
    };
    await executeTurnCommand.call(next.runtime, "Review the project.");
    assert.ok(seen);
  });

test("learn distinguishes a candidate review, its scope and literal rule text", () => {
  for (const args of [
    "",
    "整理候选规则",
    "请总结本次会话的规则。",
    "review candidates",
    "--review @远端 apps/cli",
  ]) {
    const prompt = resolveLCodeBuiltinPromptCommand(`/learn ${args}`)!;
    assert.match(prompt, /wait for the user to select/);
    assert.doesNotMatch(prompt, /Requested rule or scope/);
    if (args.includes("@远端")) assert.match(prompt, /@远端 apps\/cli/);
  }
  const rule = "整理候选规则时，保留发布前的兼容性要求";
  const prompt = resolveLCodeBuiltinPromptCommand(`/learn ${rule}`)!;
  assert.ok(prompt.includes(`Requested rule or scope:\n${rule}`));
});
