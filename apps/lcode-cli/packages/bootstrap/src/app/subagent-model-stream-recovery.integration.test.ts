import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createNodeFileSystemAdapter, createSqliteSessionStore } from "@lcode/adapters";
import { AiSdkModelAdapter } from "@lcode/adapters/model";
import {
  createInMemorySessionEventStore,
  createSessionId,
  type SessionEvent,
  type ModelNetworkStatusEvent,
} from "@lcode/contracts";
import { AgentRuntime } from "@lcode/core";
import {
  ApiKeyAccessConfig,
  ProviderApiConfig,
  ProviderConfig,
  parseLCodeBuiltinModelConfigRules,
  type RegistryModelConfig,
  type RegistryProviderConfig,
} from "@lcode/provider";

test(
  "parallel foreground Explore calls retry one child SSE request and each execute Read once",
  { timeout: 30000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "agent-stream-"));
    const file = join(root, "fixture.txt");
    await writeFile(file, "read evidence");
    const requests: string[] = [];
    const readResults: string[] = [];
    const statuses: ModelNetworkStatusEvent[] = [];
    const events: SessionEvent[] = [];
    const calls = ["healthy", "interrupted"];
    const arrived = Promise.withResolvers<void>();
    const tool = (index: number, id: string, name: string, input: unknown) => ({
      index,
      id,
      type: "function",
      function: { name, arguments: JSON.stringify(input) },
    });
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString()) as {
        messages: { role: string; content: unknown }[];
      };
      const user = body.messages.findLast((m) => m.role === "user");
      const lane =
        calls.find((id) => JSON.stringify(user?.content).includes(`prompt-${id}`)) ?? "parent";
      requests.push(lane);
      const n = requests.filter((id) => id === lane).length;
      const first = !body.messages.some((m) => m.role === "tool");
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (frame: unknown) => res.write(`data: ${JSON.stringify(frame)}\n\n`);
      const delta = (value: unknown, finish: string | null) =>
        send({ choices: [{ index: 0, delta: value, finish_reason: finish }] });
      if (lane !== "parent" && n === 1) {
        if (calls.every((id) => requests.includes(id))) arrived.resolve();
        await arrived.promise;
      }
      if (lane === "interrupted" && n === 1) {
        send({
          error: {
            type: "api_error",
            code: "upstream_http2_stream_error",
            message: "Upstream HTTP/2 stream failed",
          },
        });
      } else if (first) {
        const toolCalls =
          lane === "parent"
            ? calls.map((id, i) =>
                tool(i, `call-${id}`, "Agent", {
                  description: id,
                  prompt: `prompt-${id}`,
                  subagent_type: "Explore",
                }),
              )
            : [tool(0, `read-${lane}`, "Read", { file_path: file })];
        delta({ role: "assistant", tool_calls: toolCalls }, null);
        delta({}, "tool_calls");
      } else {
        if (lane !== "parent")
          readResults.push(
            JSON.stringify(body.messages.filter((message) => message.role === "tool")),
          );
        delta({ content: `done-${lane}` }, null);
        delta({}, "stop");
      }
      res.end("data: [DONE]\n\n");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const apiType = "openai-chat-completions";
    const baseUrl = `http://127.0.0.1:${address.port}/v1`;
    const selection = { providerId: "user-custom-provider", modelId: "gpt-4o" };
    const source = JSON.parse(
      await readFile(
        new URL("../../../../../../config/provider/lcode-builtin.json", import.meta.url),
        "utf8",
      ),
    );
    const adapter = new AiSdkModelAdapter({
      env: {},
      retry: { maxAttempts: 2, baseDelayMs: 1, jitter: false },
      statusSink: {
        publish: (event) => {
          statuses.push(event);
        },
      },
    });
    const config = parseLCodeBuiltinModelConfigRules(source.config.modelConfigRules).resolve({
      ...selection,
      apiType,
      baseUrl,
    });
    assert.deepEqual(config.validateComplete(), []);
    const modelConfig = config as RegistryModelConfig;
    const model = adapter.createModel({
      ...selection,
      modelConfig,
      options: {
        reasoningLevel: modelConfig.optionSpecs.reasoningLevel.values[0],
        maxOutputTokens: 4096,
        speed: modelConfig.optionSpecs.speed?.values[0],
      },
      providerConfig: new ProviderConfig({
        group: "standard-personal",
        access: new ApiKeyAccessConfig({ apiKey: "fixture" }),
        api: new ProviderApiConfig({ type: apiType, baseUrl }),
      }) as RegistryProviderConfig,
    });
    const store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
    const fs = createNodeFileSystemAdapter();
    const read = t.mock.method(fs, "readTextFileRange");
    const runtime = new AgentRuntime(
      createSessionId("parallel-parent"),
      {
        workingDirectory: root,
        workspacePath: root,
        modelSelection: selection,
        mode: "yolo",
        modelStreaming: "on",
        memory: { enabled: false },
        compact: { enabled: false },
        titleGeneration: { enabled: false },
        mcp: { enabled: false },
        subagents: { enabled: true, outputRootDir: root },
        toolAllowlist: ["Agent", "Read"],
      },
      {
        sessionStore: store,
        eventStore: createInMemorySessionEventStore(),
        eventSink: {
          onSessionEvent: async (event) => {
            events.push(event);
          },
        },
        modelFactory: () => model,
        fileSystemPort: fs,
      },
    );
    t.after(async () => {
      arrived.resolve();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      runtime.beginShutdown();
      await runtime.drainSessionStoreDependentCloseWork();
      await adapter.disposeAndWait();
      await store.close();
      await rm(root, { recursive: true, force: true });
    });
    const result = await runtime.executeTurn("launch two children", undefined, {
      abortSignal: t.signal,
    });
    assert.equal(result.response, "done-parent");
    assert.deepEqual(
      ["parent", ...calls].map((id) => requests.filter((lane) => lane === id).length),
      [2, 2, 3],
    );
    assert.equal(
      read.mock.calls.filter(({ arguments: [input] }) => input.path === file).length,
      2,
      JSON.stringify(readResults),
    );
    assert.ok(readResults.every((result) => result.includes("read evidence")));
    for (const id of calls) {
      const spawned = events.find(
        (event) =>
          event.type === "subagent_spawned" &&
          (event.payload as { parentToolCallId?: string }).parentToolCallId === `call-${id}`,
      );
      const childId = (spawned?.payload as { childSessionId?: string } | undefined)?.childSessionId;
      assert.ok(childId);
      const attempts = statuses.filter(
        (event) => event.type === "model_request_started" && event.sessionId === childId,
      );
      assert.deepEqual(
        attempts.map((event) => event.attempt),
        id === "interrupted" ? [1, 2, 1] : [1, 1],
      );
      assert.ok(attempts.every((event) => event.toolCallId === `call-${id}`));
      const stopped = events.filter(
        (event) =>
          event.type === "subagent_stopped" &&
          (event.payload as { childSessionId?: string }).childSessionId === childId,
      );
      assert.equal(stopped.length, 1);
      assert.equal((stopped[0]!.payload as { status: string }).status, "completed");
    }
  },
);
