import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRuntime } from "@lcode/core";
import { createNodeFileSystemAdapter, createSqliteSessionStore } from "@lcode/adapters";
import {
  createInMemorySessionEventStore,
  type Model,
  type ModelRequest,
  type SessionId,
} from "@lcode/contracts";

for (const supportsMidConversationSystem of [true, false]) {
  test(
    `ordinary tool continuations never wait for Git and preserve exact model choices (MCS=${supportsMidConversationSystem})`,
    { timeout: 15_000 },
    async (t) => {
      const root = await mkdtemp(join(await realpath(tmpdir()), "latency-demand-"));
      const store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
      await writeFile(join(root, "fixture.ts"), "export const value = 1;\n");
      const selection = {
        providerId: "fixture",
        modelId: "chosen-model",
        options: { reasoningLevel: "high", speed: "fast" },
      };
      const requests: ModelRequest[] = [];
      let gitReads = 0;
      const model: Model = {
        providerId: selection.providerId as Model["providerId"],
        modelId: selection.modelId as Model["modelId"],
        displayName: "Fixture",
        options: { ...selection.options, maxOutputTokens: 8192 },
        optionSpecs: {
          maxOutputTokens: { max: 8192, map: "maxOutputTokens" },
          reasoningLevel: { values: ["high"], map: "reasoningLevel" },
          speed: { values: ["fast"], map: "speed" },
        },
        properties: {
          requiresMfjsToolSchema: false,
          contextWindow: 1_000_000,
          outputFormat: { supportsText: true },
          supportsToolCall: true,
          supportsJsonSchemaOutput: false,
          supportsNativeWebSearch: false,
          inputFormat: {
            supportsText: true,
            supportsImage: false,
            supportsVideo: false,
            supportsAudio: false,
            supportsPdf: false,
          },
          supportsMidConversationSystem,
        },
        bind: (options = {}) => {
          if (options.reasoningLevel !== undefined) assert.equal(options.reasoningLevel, "high");
          if (options.speed !== undefined) assert.equal(options.speed, "fast");
          return { ...model, options: { ...model.options, ...options } };
        },
        generateText: async (request) => {
          requests.push(request);
          assert.doesNotMatch(JSON.stringify(request.messages), /git_context|live Git/);
          return requests.length % 2 === 1
            ? {
                text: "",
                finishReason: "tool-calls",
                usage: {},
                toolCalls: [
                  {
                    id: `read-${requests.length}`,
                    name: "Read",
                    input: { path: join(root, "fixture.ts") },
                  },
                ],
              }
            : { text: "Read complete.", finishReason: "stop", usage: {} };
        },
        streamText() {
          throw new Error("This fixture explicitly uses non-streaming requests");
        },
      };
      const runtime = new AgentRuntime(
        "sess_latency_demand" as SessionId,
        {
          workingDirectory: root,
          workspacePath: root,
          mode: "yolo",
          modelSelection: selection,
          modelStreaming: "off",
          memory: { enabled: false },
          compact: { enabled: false },
          subagents: { enabled: false },
          mcp: { enabled: false },
          titleGeneration: { enabled: false },
          toolAllowlist: ["Read"],
        },
        {
          sessionStore: store,
          fileSystemPort: createNodeFileSystemAdapter(),
          modelFactory: ({ selection: requested }) => {
            assert.equal(requested.providerId, selection.providerId);
            assert.equal(requested.modelId, selection.modelId);
            assert.equal(requested.options?.reasoningLevel, "high");
            assert.equal(requested.options?.speed, "fast");
            return model;
          },
          eventStore: createInMemorySessionEventStore(),
          resolveGitContext: () => {
            gitReads++;
            return new Promise(() => {});
          },
        },
      );
      t.after(async () => {
        runtime.beginShutdown();
        await store.close();
        await rm(root, { recursive: true, force: true });
      });
      await runtime.executeTurn("Read fixture.ts", undefined, { abortSignal: t.signal });
      await runtime.executeTurn("Read it again", undefined, { abortSignal: t.signal });
      assert.equal(requests.length, 4);
      assert.equal(gitReads, 0);
    },
  );
}
