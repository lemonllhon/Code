import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { AgentRuntime } from "@lcode/core";
import { NodeExecutionAdapter, createSqliteSessionStore } from "@lcode/adapters";
import {
  CoreErrorType,
  createInMemorySessionEventStore,
  createSessionId,
  type ExecutionPort,
  type ExecutionRunOptions,
  type Model,
  type ModelTextRequest,
  type TurnInputIntentMetadata,
} from "@lcode/contracts";
import type { CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import { V4CommandExecutor } from "./commands/executor.js";
import type { V4CommandCoreHost, V4SessionRecordView } from "./commands/types.js";

for (const type of ["editUserQuery", "retryTurn"] as const) {
  test(
    `${type}: real Bash cancellation result commits before SQLite rewind and the next model request`,
    { timeout: 15_000 },
    async (t) => {
      const base = await realpath(tmpdir());
      const root = await mkdtemp(join(base, "lcode-edit-bash-"));
      const store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
      const adapter = new NodeExecutionAdapter({ outputRootDir: join(root, "output") });
      const started = Promise.withResolvers<void>();
      const cancelled = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const requests: ModelTextRequest[] = [];
      const order: string[] = [];
      const savePart = store.savePart.bind(store);
      store.savePart = async (part) => {
        if (
          part.type === "tool" &&
          part.callID === "old-Bash-call" &&
          part.state.status === "error"
        ) {
          cancelled.resolve();
          await release.promise;
          order.push("Bash cancellation committed");
        }
        return savePart(part);
      };
      const script = join(root, "wait.cjs");
      await writeFile(script, "setInterval(()=>{},1000);");
      const command = `"${process.execPath.replaceAll("\\", "/")}" "${script.replaceAll("\\", "/")}"`;
      const runOptions = (options?: ExecutionRunOptions): ExecutionRunOptions => ({
        ...options,
        onEvent: async (event) => {
          if (event.type === "started") started.resolve();
          await options?.onEvent?.(event);
        },
      });
      // 使用真实子进程；上面的存储 barrier 控制其取消结果提交，避免用 sleep 猜测竞态窗口。
      const execution: ExecutionPort = {
        run: async (request, options) => {
          return adapter.run(request, runOptions(options));
        },
      };
      const model = {
        providerId: "fixture",
        modelId: "fixture",
        options: {},
        optionSpecs: { maxOutputTokens: { max: 4096 }, reasoningLevel: { values: [] } },
        properties: {
          contextWindow: 128000,
          inputFormat: { supportsText: true },
          outputFormat: { supportsText: true },
          supportsToolCall: true,
          supportsMidConversationSystem: true,
        },
        generateText: async (request: ModelTextRequest) => {
          requests.push(request);
          if (requests.length === 1)
            return {
              text: "running Bash",
              finishReason: "tool-calls",
              usage: {},
              toolCalls: [
                {
                  id: "old-Bash-call",
                  name: "Bash",
                  input: { command, description: "wait for cancellation" },
                },
              ],
            };
          order.push("new model request");
          assert.equal(requests.length, 2, "edited input must run exactly once");
          assert.doesNotMatch(JSON.stringify(request.messages), /old-Bash-call|Bash was cancelled/);
          return { text: "edited result", finishReason: "stop", usage: {} };
        },
      } as unknown as Model;
      const sessionId = createSessionId();
      const runtime = new AgentRuntime(
        sessionId,
        {
          workingDirectory: root,
          workspacePath: root,
          mode: "yolo",
          modelStreaming: "off",
          modelSelection: { providerId: "fixture", modelId: "fixture" },
          compact: { enabled: false },
          memory: { enabled: false },
          mcp: { enabled: false },
          subagents: { enabled: false },
          titleGeneration: { enabled: false },
          toolAllowlist: ["Bash"],
          nativeSearchEnhancementsEnabled: false,
        },
        {
          modelFactory: () => model,
          sessionStore: store,
          executionPort: execution,
          eventStore: createInMemorySessionEventStore(),
        },
      );
      const initial = await runtime.admitPrompt("original question", undefined, {
        abortSignal: t.signal,
        inputId: "original-command",
      });
      assert.equal(initial.kind, "started");
      if (initial.kind !== "started") assert.fail("initial prompt not admitted");
      const initialOutcome = initial.completion.catch((error) => error);
      let nextCompletion: Promise<unknown> | undefined;
      t.after(async () => {
        release.resolve();
        runtime.stopActiveForegroundExecution();
        runtime.beginShutdown();
        await Promise.allSettled([initialOutcome, nextCompletion]);
        await adapter.close();
        await store.close();
        assert.ok(root.startsWith(base + sep));
        await rm(root, { recursive: true, force: true });
      });
      await Promise.race([
        started.promise,
        initial.completion.then(() => assert.fail("Bash did not start")),
      ]);
      const messages = await store.messages({ sessionID: sessionId });
      const user = messages.find((message) => message.info.role === "user");
      const assistant = messages.find((message) =>
        message.parts.some((part) => part.type === "tool"),
      );
      assert.ok(user);
      assert.ok(assistant);
      const record = {
        persistence: "immediate",
        traceContext: { traceId: "fixture-edit" },
        app: {
          sessionId,
          runtime,
          readTarget: async () => null,
          sendInput: async (
            input: { text: string },
            options: { inputId: string; intent: TurnInputIntentMetadata },
          ) => {
            const admission = await runtime.admitPrompt(input.text, undefined, {
              ...options,
              abortSignal: t.signal,
            });
            assert.equal(admission.kind, "started");
            if (admission.kind !== "started") assert.fail("edited prompt not admitted");
            nextCompletion = admission.completion;
            return {
              kind: "started_turn",
              turnId: admission.turnId,
              completion: admission.completion,
            };
          },
        },
      } as unknown as V4SessionRecordView;
      const host = {
        getRecord: () => record,
        resolveRowActionTarget: () => ({
          ok: true,
          messageId: assistant.info.id,
          editTarget: {
            transcriptMessageId: user.info.id,
            intent: {
              kind: "sendText",
              text: "original question",
              sourceCommandId: "original-command",
            },
          },
        }),
        afterLegacyStateMutation: async (_record: unknown, reason: string) => {
          if (reason === "session_rewound") order.push("rewind");
        },
      } as unknown as V4CommandCoreHost;
      const editing = new V4CommandExecutor(host).execute({
        type,
        commandId: "edited-command",
        clientId: "fixture-client",
        sessionId,
        issuedAt: 1,
        payload: { target: { rowId: 1, entityId: user.info.id }, newText: "edited question" },
      } as CommandEnvelope);
      await Promise.race([
        cancelled.promise,
        editing.then(() =>
          assert.fail("edit completed before Bash cancellation result was committed"),
        ),
      ]);
      assert.equal(
        (await store.getSession(sessionId))?.revert,
        undefined,
        "history must remain on the old branch while Bash is settling",
      );
      assert.equal(requests.length, 1);
      release.resolve();
      await editing;
      await nextCompletion;
      assert.equal((await initialOutcome).type, CoreErrorType.TurnCancelled);
      assert.deepEqual(order, ["Bash cancellation committed", "rewind", "new model request"]);
      assert.equal((await store.getSession(sessionId))?.revert?.branchGeneration, 1);
      assert.equal(requests.length, 2);
    },
  );
}
