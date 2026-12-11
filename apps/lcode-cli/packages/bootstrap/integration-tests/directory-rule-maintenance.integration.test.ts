import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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

for (const input of [
  "Remember this project rule for future releases: validate both manifests before publishing.",
  "/learn Validate both manifests before publishing.",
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
    const app = createInputFacade({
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
    if (learn) {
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
        yield { type: "text_delta", text: "Which rule?" };
        yield { type: "finish", finishReason: "stop", usage: {} };
      };
      await app.submitPrompt("/learn");
      await assert.rejects(readFile(path), { code: "ENOENT" });
    }
    let asked = false;
    model.streamText = async function* (request) {
      if (!asked) {
        asked = true;
        assert.match(JSON.stringify(request), /maintain its AGENTS.md/);
        if (learn) assert.match(JSON.stringify(request.messages), /Requested rule or scope/);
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
      learn ? ["/learn", input] : [input],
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
