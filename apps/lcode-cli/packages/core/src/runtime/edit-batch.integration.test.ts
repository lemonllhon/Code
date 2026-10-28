import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSessionId,
  type Model,
  type ModelTextRequest,
  type ModelTextResult,
  type FileSystemPort,
  type MessageWithParts,
  type SessionEvent,
} from "@lcode/contracts";
import { AgentRuntime } from "./agent-runtime.js";
import { MessageHistoryImpl } from "../agent/message-history.js";
import { hydrateMessageHistoryFromSession } from "../agent/session-history-hydrator.js";

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const)
  for (const streaming of ["off", "on"] as const) {
    for (const readMode of ["range", "adaptive"] as const) {
      test(
        `${deliveryKind}/${streaming}/${readMode}: real Read, atomic Edit, complete persisted diff and cold replay`,
        { timeout: 20_000 },
        async (t) => {
          const root = await mkdtemp(join(tmpdir(), "lcode-edit-batch-"));
          const file = join(root, "source.ts");
          const middle =
            readMode === "adaptive"
              ? Array.from({ length: 448 }, (_, i) => `const item${i} = ${i};`).join("\n")
              : "middle";
          let text = `first\n${middle}\nlast\n`;
          let reads = 0;
          let revision = { id: "initial", mtimeMs: 1, sizeBytes: Buffer.byteLength(text) };
          let writes = 0,
            steps = 0;
          const parts: unknown[] = [],
            events: SessionEvent[] = [];
          const observations: unknown[] = [];
          const next = (request: ModelTextRequest): ModelTextResult => {
            steps++;
            assert.ok(steps <= 3);
            if (steps === 1)
              return {
                text: "",
                usage: {},
                finishReason: "tool-calls",
                toolCalls: [
                  {
                    id: "read",
                    name: "Read",
                    input:
                      readMode === "adaptive"
                        ? { file_path: file }
                        : { file_path: file, offset: 1, limit: 3 },
                  },
                ],
              };
            if (steps === 2) {
              assert.match(JSON.stringify(request.messages), /first/u);
              if (readMode === "adaptive")
                assert.match(JSON.stringify(request.messages), /item447/);
              return {
                text: "",
                usage: {},
                finishReason: "tool-calls",
                toolCalls: [
                  {
                    id: "batch",
                    name: "Edit",
                    input: {
                      file_path: file,
                      old_string: "first",
                      new_string: "FIRST",
                      additional_edits: [{ old_string: "last", new_string: "LAST" }],
                    },
                  },
                ],
              };
            }
            assert.equal(writes, 1);
            assert.equal(text, `FIRST\n${middle}\nLAST\n`);
            assert.equal(reads, 1, "coherent file needs no supplementary Read/model request");
            assert.match(JSON.stringify(request.messages), /one atomic edit/u);
            return { text: "done", usage: {}, finishReason: "stop" };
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
            generateText: async (request: ModelTextRequest) => next(request),
            streamText: async function* (request: ModelTextRequest) {
              const result = next(request);
              for (const toolCall of result.toolCalls ?? []) yield { type: "tool_call", toolCall };
              if (result.text) yield { type: "text_delta", text: result.text };
              yield { type: "finish", finishReason: result.finishReason, usage: result.usage };
            },
          } as unknown as Model;
          const port = {
            stat: async () => ({
              path: file,
              kind: "file",
              sizeBytes: revision.sizeBytes,
              revision,
            }),
            readTextFileRange: async () => {
              reads++;
              return {
                path: file,
                content: text,
                encoding: "utf8",
                lineEndings: "LF",
                bytesRead: revision.sizeBytes,
                sizeBytes: revision.sizeBytes,
                truncated: false,
                startLine: 1,
                lineCount: text.split("\n").length,
                totalLines: text.split("\n").length,
                revision,
              };
            },
            readTextFile: async () => ({
              path: file,
              content: text,
              encoding: "utf8",
              lineEndings: "LF",
              bytesRead: revision.sizeBytes,
              sizeBytes: revision.sizeBytes,
              truncated: false,
              revision,
            }),
            writeTextFile: async (input: {
              content: string;
              atomic?: boolean;
              expectedRevision?: { id: string };
            }) => {
              assert.equal(input.atomic, true);
              assert.equal(input.expectedRevision?.id, revision.id);
              text = input.content;
              writes++;
              revision = { id: "updated", mtimeMs: 2, sizeBytes: Buffer.byteLength(text) };
              return { path: file, bytesWritten: revision.sizeBytes, revision };
            },
          } as FileSystemPort;
          const logger = {
            info: (_message: string, data: unknown) => observations.push(data),
            debug: () => {},
            warn: () => {},
            error: () => {},
            child: () => logger,
          };
          const runtime = new AgentRuntime(
            createSessionId(),
            {
              workingDirectory: root,
              clientMode: deliveryKind,
              deliveryKind,
              mode: "yolo",
              taskType: "interactive",
              capabilityExposure: "grouped",
              compact: { enabled: false },
              memory: { enabled: false },
              mcp: { enabled: false },
              subagents: { enabled: false },
              titleGeneration: { enabled: false },
              modelSelection: { providerId: "fixture", modelId: "fixture" },
              modelStreaming: streaming,
              streamingToolExecution: streaming === "on" ? "readOnly" : "off",
              toolAllowlist: ["Read", "Edit", "ToolSearch"],
              nativeSearchEnhancementsEnabled: false,
            },
            {
              modelFactory: () => model,
              fileSystemPort: port,
              logger: logger as never,
              eventStore: {
                append: async (event: SessionEvent) => {
                  const stored = { ...event, sequenceNumber: events.length + 1 };
                  events.push(stored);
                  return stored;
                },
                getEvents: async () => events,
              } as never,
            },
          );
          const internal = runtime as unknown as {
            ensureContextInitialized(): Promise<void>;
            persistPart(part: unknown): Promise<void>;
          };
          internal.ensureContextInitialized = async () => {};
          internal.persistPart = async (part) => {
            parts.push(structuredClone(part));
          };
          try {
            await runtime.executeTurn("Update both labels", undefined, { abortSignal: t.signal });
            assert.equal(steps, 3);
            const completed = parts.find(
              (part: any) => part.tool === "Edit" && part.state?.status === "completed",
            ) as any;
            assert.ok(completed);
            assert.equal(completed.state.input.additional_edits.length, 1);
            assert.match(JSON.stringify(completed.state.metadata.display), /\+FIRST/u);
            assert.match(JSON.stringify(completed.state.metadata.display), /\+LAST/u);
            const history = new MessageHistoryImpl();
            await hydrateMessageHistoryFromSession({
              messages: [
                {
                  info: { id: "user", role: "user", time: { created: 1 } },
                  parts: [{ id: "input", type: "text", text: "Update" }],
                },
                {
                  info: {
                    id: "assistant",
                    parentID: "user",
                    role: "assistant",
                    time: { created: 2, completed: 3 },
                  },
                  parts: [completed],
                },
              ] as unknown as MessageWithParts[],
              history,
            });
            assert.match(JSON.stringify(history.toRuntimeEntries()), /one atomic edit/u);
            const replayed = history
              .toRuntimeEntries()
              .find((entry) => entry.kind !== "attachment" && entry.message.role === "assistant");
            assert.equal(
              replayed?.kind !== "attachment" &&
                (replayed?.message.toolCalls?.[0]?.input as any)?.additional_edits?.length,
              1,
            );
            const requestLogs = observations.filter(
              (entry: any) => entry.event === "model.request.started",
            ) as any[];
            assert.deepEqual(
              requestLogs.map((row) => row.requestOrdinal),
              [1, 2, 3],
            );
            assert.equal(requestLogs[2].contextSources.declaredEditReplacements, 2);
            assert.doesNotMatch(
              JSON.stringify(requestLogs),
              new RegExp(root.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"),
            );
          } finally {
            await runtime.closeBrowserSession();
            await rm(root, { recursive: true, force: true });
          }
        },
      );
    }
  }
