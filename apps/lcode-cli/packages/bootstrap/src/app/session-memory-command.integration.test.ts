import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createNodeFileSystemAdapter, createSqliteSessionStore } from "@lcode/adapters";
import { AgentRuntime } from "@lcode/core";
import {
  createInMemorySessionEventStore,
  getCurrentModelInvocationContext,
  type Model,
  type ModelRequest,
  type SessionId,
} from "@lcode/contracts";
import { ProductProjection } from "../lcode-protocol-v4/product-projection.js";
import { listProtocolSlashCommands } from "../lcode-protocol/slash-commands.js";

for (const scenario of [
  "success",
  "fallback",
  "rewind",
  "disabled",
  "generation",
  "verification",
  "context",
  "source",
  "verification-source",
] as const) {
  const enabled = scenario !== "disabled";
  test(`a submitted /memory command returns a durable receipt (${scenario})`, async () => {
    const root = await mkdtemp(join(await realpath(tmpdir()), "session-memory-command-"));
    const store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
    const note = "Check both release manifests before publishing.";
    const sessionId = "sess_memory_command_fixture" as SessionId;
    let phase = "seed";
    const defaults: boolean[] = [];
    const maxOutput = scenario === "generation" ? 4096 : 32768;
    const model = {
      providerId: "fixture",
      modelId: "review",
      displayName: "Fixture",
      optionSpecs: {
        maxOutputTokens: { max: maxOutput },
        reasoningLevel: { values: ["low", "high"] },
      },
      options: { reasoningLevel: "high", maxOutputTokens: maxOutput },
      properties: {
        get contextWindow() {
          return phase === "review" && scenario === "context" ? 1024 : 100000;
        },
        inputFormat: { supportsText: true },
        supportsMidConversationSystem: true,
      },
      bind: () => model,
      async generateText(req: ModelRequest) {
        if (phase === "seed") return { text: "Understood.", finishReason: "stop", usage: {} };
        assert.deepEqual(req.tools, []);
        assert.equal(req.options?.reasoningLevel, "high");
        defaults.push(getCurrentModelInvocationContext()?.omitReasoningOptionMap === true);
        if (scenario === "fallback" && defaults.length === 1)
          throw Object.assign(new Error("unsupported effort"), {
            statusCode: 400,
            data: { error: { param: "reasoning_effort", code: "unsupported_value" } },
          });
        const data = JSON.parse(String(req.messages[1]!.content));
        assert.equal(
          data.sources.filter((source: { kind: string }) => source.kind === "session").length,
          1,
        );
        assert.ok(
          data.sources.some((source: { content: string }) => source.content.includes(note)),
        );
        if (scenario === "rewind")
          assert.doesNotMatch(JSON.stringify(data.sources), /RETRACTED_NOTE/);
        // 重现辅助模型用完整个 4096 档预算推理、没有正文的响应。
        if (req.options!.maxOutputTokens! <= 4096 || (data.items && scenario === "verification")) {
          return {
            text: data.items
              ? JSON.stringify({
                  decisions: data.items.map((item: { itemId: string }) => ({
                    itemId: item.itemId,
                    accept: true,
                    reason: "Supported",
                  })),
                })
              : "",
            finishReason: "length",
            usage: {
              outputTokens: req.options!.maxOutputTokens!,
              reasoningTokens: data.items ? 4096 : req.options!.maxOutputTokens!,
            },
          };
        }
        assert.equal(req.options!.maxOutputTokens, data.items ? 8192 : 16384);
        const response = data.items
          ? {
              decisions: data.items.map((item: { itemId: string }) => ({
                itemId: item.itemId,
                accept: true,
                reason: "User adopted this release check.",
              })),
            }
          : {
              summary: "Release checks",
              items: [
                {
                  fileName: "release-checks.md",
                  content: note,
                  reason: "User adopted this check.",
                  sourceIds: [data.sources[0].id],
                },
              ],
            };
        return {
          text: JSON.stringify(response),
          finishReason: "stop",
          usage: { outputTokens: 5000, reasoningTokens: 4096 },
        };
      },
    } as unknown as Model;
    const runtime = new AgentRuntime(
      sessionId,
      {
        language: "zh-CN",
        workingDirectory: root,
        workspacePath: root,
        mode: "yolo",
        modelSelection: { providerId: "fixture", modelId: "review" },
        modelStreaming: "off",
        memory: {
          enabled,
          use: true,
          storageLocation: "workspace",
          cliStorageRoot: join(root, "profile"),
        },
        compact: { enabled: false },
        subagents: { enabled: false },
        mcp: { enabled: false },
        titleGeneration: { enabled: false },
        toolAllowlist: ["MemoryReview"],
      },
      {
        sessionStore: store,
        fileSystemPort: createNodeFileSystemAdapter(),
        modelFactory: () => model,
        eventStore: createInMemorySessionEventStore(),
      },
    );
    try {
      const catalog = await listProtocolSlashCommands({
        workingDirectory: root,
        homeDirectory: root,
        skipUserConfig: true,
      });
      assert.deepEqual(
        catalog.filter((entry) => entry.name === "memory").map((entry) => entry.source),
        ["builtin"],
      );
      await writeFile(join(root, "AGENTS.md"), "Fixture instructions.\n");
      await runtime.executeTurn(note, undefined, {
        modelExecution: { memoryExtraction: "skip", selectionScope: "execution" },
      });
      if (scenario === "rewind") {
        const kept = await store.messages({ sessionID: sessionId });
        await runtime.executeTurn("RETRACTED_NOTE", undefined, {
          modelExecution: { memoryExtraction: "skip", selectionScope: "execution" },
        });
        const history = await store.messages({ sessionID: sessionId });
        await store.setRevert({
          sessionID: sessionId,
          revert: {
            messageID: kept.at(-1)!.info.id,
            keptMessageIDs: kept.map((message) => message.info.id),
            targetMessageID: history[kept.length]!.info.id,
            branchCutAfterMessageID: history.at(-1)!.info.id,
            branchGeneration: 1,
          },
        });
      }
      phase = "review";
      if (scenario === "source" || scenario === "verification-source") {
        const read = store.readTranscriptWindow.bind(store);
        store.readTranscriptWindow = async (input) => {
          const window = await read(input);
          return scenario === "verification-source" && !defaults.length
            ? window
            : { ...window, boundaryFound: false };
        };
      }
      const live = new ProductProjection(sessionId, "memory-command-test");
      const off = runtime.subscribeEvents({
        onSessionEvent: async (event) => {
          live.applyEvent(event);
        },
      });
      const { response } = await runtime.executeTurn("/memory 发布流程");
      off();
      assert.ok(
        JSON.stringify(live.getSnapshot()).includes(response),
        "receipt appears in the live chat",
      );
      const memoryPath = join(root, ".lcode", "memory", "release-checks.md");
      if (scenario === "source" || scenario === "verification-source") {
        assert.match(response, scenario === "source" ? /候选生成/ : /独立核验/);
        assert.match(response, /证据/);
        assert.match(response, /未保存/);
        assert.deepEqual(defaults, scenario === "source" ? [] : [false]);
        await assert.rejects(readFile(memoryPath), { code: "ENOENT" });
      } else if (
        scenario === "generation" ||
        scenario === "verification" ||
        scenario === "context"
      ) {
        assert.match(response, scenario === "verification" ? /独立核验/ : /候选生成/);
        assert.match(response, scenario === "context" ? /上下文/ : /输出上限/);
        assert.match(response, /未保存/);
        assert.deepEqual(
          defaults,
          scenario === "verification" ? [false, false] : scenario === "generation" ? [false] : [],
        );
        await assert.rejects(readFile(memoryPath), { code: "ENOENT" });
      } else if (enabled) {
        assert.match(response, /已保存 1 条/);
        assert.match(await readFile(memoryPath, "utf8"), /both release manifests/);
        const expected = scenario === "fallback" ? [false, true, true] : [false, false];
        assert.deepEqual(defaults, expected);
        const repeat = await runtime.executeTurn("/memory release-checks");
        assert.match(repeat.response, /没有需要新增或更新/);
        assert.deepEqual(defaults, [...expected, false]);
      } else {
        assert.match(response, /无法整理项目记忆/);
        assert.deepEqual(defaults, []);
        await assert.rejects(readFile(memoryPath), { code: "ENOENT" });
      }
      assert.ok(
        (await store.messages({ sessionID: sessionId })).some((message) =>
          message.parts.some((part) => part.type === "text" && part.text === response),
        ),
      );
      assert.equal(await readFile(join(root, "AGENTS.md"), "utf8"), "Fixture instructions.\n");
    } finally {
      runtime.beginShutdown();
      await store.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}
