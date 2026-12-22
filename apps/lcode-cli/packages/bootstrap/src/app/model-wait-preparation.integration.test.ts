import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createNodeFileSystemAdapter,
  createNodeToolArtifactStore,
  createSqliteSessionStore,
} from "@lcode/adapters";
import { AgentRuntime } from "@lcode/core";
import {
  createInMemorySessionEventStore,
  getCurrentModelInvocationContext,
  SessionEventType,
  type Model,
  type ModelRequest,
  type ModelNetworkStatusEvent,
  type SessionId,
  type SessionEvent,
} from "@lcode/contracts";
import { ProductProjection } from "../lcode-protocol-v4/product-projection.js";

for (const tool of ["Read", "Write"] as const) {
  test(
    `real ${tool} → next model call prepares results before content without an extra tool or model call`,
    { timeout: 20000 },
    async (t) => {
      const root = await mkdtemp(join(await realpath(tmpdir()), "lcode-wait-"));
      const file = join(root, "sample.ts");
      const source = "export const sample = 1;\n";
      if (tool === "Read") await writeFile(file, source);
      const store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
      const sessionId = "wait-fixture" as SessionId;
      const projection = new ProductProjection(sessionId, "epoch");
      const events: SessionEvent[] = [];
      const prepared = Promise.withResolvers<void>();
      const requests: ModelRequest[] = [];
      const selection = { providerId: "fixture", modelId: "fixture" };
      const model = {
        ...selection,
        displayName: "Fixture",
        options: { maxOutputTokens: 4096, reasoningLevel: "none" },
        optionSpecs: { maxOutputTokens: { max: 4096 }, reasoningLevel: { values: ["none"] } },
        properties: {
          contextWindow: 64000,
          inputFormat: { supportsText: true },
          supportsMidConversationSystem: true,
          supportsToolCall: true,
        },
        bind: () => model,
        streamText(request: ModelRequest) {
          requests.push(request);
          const step = requests.length;
          const sink = getCurrentModelInvocationContext()?.statusSink;
          assert.ok(sink);
          const status = (type: string) =>
            sink.publish({
              type,
              requestId: "req-" + step,
              querySource: "main_turn",
              attempt: 1,
              sessionId,
              ...selection,
            } as ModelNetworkStatusEvent);
          return (async function* () {
            await status("model_request_started");
            if (step === 1) {
              yield {
                type: "tool_call",
                toolCall: {
                  id: "tool-one",
                  name: tool,
                  input:
                    tool === "Write" ? { file_path: file, content: source } : { file_path: file },
                },
              };
            } else {
              assert.equal(await readFile(file, "utf8"), source);
              assert.ok(events.some((event) => event.type === SessionEventType.ToolCallResult));
              if (tool === "Write")
                assert.ok(
                  events.some((event) => event.type === SessionEventType.CheckpointCreated),
                );
              await prepared.promise;
              const activity = projection.getSnapshot().control.activity;
              assert.equal(activity?.phase, "waitingForModel");
              if (tool === "Read") {
                assert.deepEqual(activity?.waitWork, { outlines: 1 });
              } else {
                assert.equal(activity?.waitWork?.changedFiles, 1);
                assert.equal(activity?.waitWork?.additions, 1);
                assert.equal(activity?.waitWork?.deletions, 0);
              }
              yield { type: "text_delta", text: "Finished." };
            }
            await status("model_request_completed");
            yield { type: "finish", finishReason: step === 1 ? "tool-calls" : "stop", usage: {} };
          })();
        },
      } as unknown as Model;
      const runtime = new AgentRuntime(
        sessionId,
        {
          workingDirectory: root,
          workspacePath: root,
          mode: "yolo",
          modelSelection: selection,
          modelStreaming: "on",
          memory: { enabled: false },
          compact: { enabled: false },
          subagents: { enabled: false },
          mcp: { enabled: false },
          titleGeneration: { enabled: false },
          toolAllowlist: [tool],
        },
        {
          sessionStore: store,
          modelFactory: () => model,
          fileSystemPort: createNodeFileSystemAdapter(),
          artifactStore: createNodeToolArtifactStore({
            rootDir: join(root, "artifacts"),
            imageCacheRootDir: join(root, "images"),
            videoCacheRootDir: join(root, "videos"),
          }),
          eventStore: createInMemorySessionEventStore(),
          eventSink: {
            onSessionEvent(event) {
              events.push(event);
              projection.applyEvent(event);
              if (event.type === SessionEventType.ModelWaitPrepared) prepared.resolve();
            },
          },
        },
      );
      t.after(async () => {
        runtime.beginShutdown();
        await store.close();
        await rm(root, { recursive: true, force: true });
      });
      await runtime.executeTurn(tool + " sample.ts", undefined, { abortSignal: t.signal });
      assert.equal(await readFile(file, "utf8"), source);
      assert.equal(requests.length, 2);
      const summaries = events.filter((event) => event.type === SessionEventType.ModelWaitPrepared);
      assert.equal(summaries.length, 1);
      assert.doesNotMatch(JSON.stringify(summaries[0]?.payload), /sample|file_path|export const/);
      assert.equal(
        events.filter((event) => event.type === SessionEventType.ToolCallStarted).length,
        1,
      );
      assert.ok(events.some((event) => event.type === SessionEventType.TurnComplete));
      assert.equal(projection.getSnapshot().control.activity, undefined);
    },
  );
}
