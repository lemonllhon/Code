import assert from "node:assert/strict";
import test from "node:test";
import type {
  MessagePart,
  MessageWithParts,
  ModelTextRequest,
  ModelTextResult,
  ToolPart,
} from "@lcode/contracts";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { executeTurnCommand } from "./turn.js";
import { recoveryFile } from "../../tool/handlers/edit-read-recovery.test-support.js";
import { hydrateReadFileStateFromSession } from "../../agent/read-file-state-hydrator.js";
import { hydrateMessageHistoryFromSession } from "../../agent/session-history-hydrator.js";
import { createMessageHistory } from "../../agent/message-history.js";
import { parseReadFileStateInvalidation } from "../../tool/read-file-state-invalidation.js";
import type { ReadFileStateMap } from "../../tool/types.js";

function transcript(parts: ToolPart[]): MessageWithParts[] {
  return [
    {
      info: { id: "user", role: "user", time: { created: 1 } },
      parts: [{ id: "input", type: "text", text: "Update the fixture" }],
    },
    ...parts.map((part, i) => ({
      info: {
        id: `assistant-${i}`,
        parentID: i ? `assistant-${i - 1}` : "user",
        role: "assistant",
        time: { created: i + 2, completed: i + 3 },
      },
      parts: [part],
    })),
  ] as unknown as MessageWithParts[];
}

for (const deliveryKind of ["desktop-continuous", "web-remote-replayable"] as const)
  for (const mode of ["non-streaming", "end-of-stream", "during-stream"] as const)
    for (const mcs of [true, false])
      test(`${deliveryKind}/${mode}/MCS=${mcs}: failed edit, real reread, one commit and cold recovery`, async (t) => {
        const f = recoveryFile();
        const { runtime, model } = createMockRuntime(
          {
            workingDirectory: f.root,
            workspacePath: f.root,
            clientMode: deliveryKind,
            deliveryKind,
            mode: "yolo",
            modelStreaming: mode === "non-streaming" ? "off" : "on",
            streamingToolExecution: mode === "during-stream" ? "readOnly" : "off",
            toolAllowlist: ["Read", "Edit", "Sibling"],
          },
          undefined,
          undefined,
          { fileSystemPort: f.port },
        );
        t.after(() => runtime.beginShutdown());
        model.properties.supportsMidConversationSystem = mcs;
        const persisted = new Map<string, ToolPart>();
        runtime.persistPart = async (part: MessagePart) => {
          if (
            part.type === "tool" &&
            (part.state.status === "completed" || part.state.status === "error")
          )
            persisted.set(part.id, structuredClone(part));
          return part;
        };
        let siblings = 0;
        runtime.registry.register({
          metadata: {
            name: "Sibling",
            description: "Fixture read",
            readOnly: true,
            concurrentSafe: true,
            riskLevel: "low",
            sideEffectScope: "none",
          },
          inputSchema: { type: "object" },
          outputSchema: { type: "object" },
          handler: async () => {
            siblings++;
            return { observed: true };
          },
        });
        let step = 0;
        let invalidatedTranscript: MessageWithParts[] = [];
        let rereadTranscript: MessageWithParts[] = [];
        const next = (request: ModelTextRequest): ModelTextResult => {
          assert.ok(++step <= 7, "the fixture must recover without hidden retries");
          const call = (
            id: string,
            name: string,
            input: Record<string, unknown>,
          ): ModelTextResult => ({
            text: "",
            finishReason: "tool-calls",
            usage: {},
            toolCalls: [{ id, name, input }],
          });
          const edit = { file_path: f.file, old_string: "alpha", new_string: "ALPHA" };
          if (step === 1) return call("unread", "Edit", edit);
          if (step === 2) {
            const feedback = request.messages.find(
              (m) => m.role === "tool" && m.toolCallId === "unread",
            );
            assert.ok(feedback?.isError);
            assert.match(JSON.stringify(feedback.content), /missing_read.*Next call Read/s);
            const result = call("read", "Read", { file_path: f.file });
            result.toolCalls!.push({ id: "sibling", name: "Sibling", input: {} });
            return result;
          }
          if (step === 3) return call("mismatch", "Edit", { ...edit, old_string: "obsolete" });
          if (step === 4) {
            const feedback = request.messages.find(
              (m) => m.role === "tool" && m.toolCallId === "mismatch",
            );
            assert.ok(feedback?.isError);
            assert.match(JSON.stringify(feedback.content), /old_string_not_found/);
            invalidatedTranscript = transcript([...persisted.values()]);
            return call("blind-retry", "Edit", edit);
          }
          if (step === 5) {
            assert.equal(f.writes.length, 0);
            const feedback = request.messages.find(
              (m) => m.role === "tool" && m.toolCallId === "blind-retry",
            );
            assert.match(JSON.stringify(feedback?.content), /missing_read/);
            return call("reread", "Read", { file_path: f.file });
          }
          if (step === 6) {
            const content = request.messages.find(
              (m) => m.role === "tool" && m.toolCallId === "reread",
            )?.content;
            assert.match(JSON.stringify(content), /alpha/);
            assert.doesNotMatch(JSON.stringify(content), /file_unchanged/);
            rereadTranscript = transcript([...persisted.values()]);
            return call("corrected", "Edit", edit);
          }
          assert.equal(f.writes.length, 1);
          return { text: "Updated.", finishReason: "stop", usage: {} };
        };
        model.generateText = async (request) => next(request);
        model.streamText = async function* (request) {
          const result = next(request);
          for (const toolCall of result.toolCalls ?? []) yield { type: "tool_call", toolCall };
          if (result.text) yield { type: "text_delta", text: result.text };
          yield { type: "finish", finishReason: result.finishReason, usage: result.usage };
        };
        const result = await executeTurnCommand.call(runtime, "Update fixture", undefined);
        assert.equal(result.response, "Updated.");
        assert.equal(siblings, 1);
        assert.equal(f.reads(), 2);
        assert.equal(f.text(), "ALPHA\nbeta\n");
        for (const [messages, expected] of [
          [invalidatedTranscript, 0],
          [rereadTranscript, 1],
        ] as const) {
          const state: ReadFileStateMap = new Map();
          await hydrateReadFileStateFromSession({
            messages: [...messages],
            readFileState: state,
            workingDirectory: f.root,
            workspaceRoot: f.root,
          });
          assert.equal(
            state.size,
            expected,
            "resume must not resurrect invalidated read authorization",
          );
        }
        const foreignState: ReadFileStateMap = new Map();
        await hydrateReadFileStateFromSession({
          messages: invalidatedTranscript,
          readFileState: foreignState,
          workingDirectory: f.root,
          workspaceRoot: f.root,
          workspaceIdentity: "other-device-identity",
        });
        assert.equal(
          foreignState.size,
          0,
          "a different workspace cannot import the original read or its invalidation",
        );
        const scopedStates = new Map<string, ReadFileStateMap>();
        await hydrateReadFileStateFromSession({
          messages: rereadTranscript,
          readFileState: foreignState,
          workingDirectory: f.root,
          workspaceRoot: f.root,
          workspaceIdentity: "other-device-identity",
          workspaceReadStates: scopedStates,
        });
        assert.equal(foreignState.size, 0);
        assert.equal(scopedStates.get(f.root)?.size, 1);
        const history = createMessageHistory();
        await hydrateMessageHistoryFromSession({ history, messages: invalidatedTranscript });
        const failure = history
          .toRuntimeEntries()
          .find((e) => e.message.role === "tool" && e.message.toolCallId === "mismatch");
        assert.ok(failure?.message.isError);
        assert.match(
          JSON.stringify(failure.message.content),
          /old_string_not_found.*Next call Read/s,
        );
        assert.equal(persisted.size, 7, "each tool call closes exactly once");
      });

test("invalidation metadata validates versions, reasons, paths and counts without interpreting error text", () => {
  const valid = {
    schemaVersion: 1,
    path: "/fixture/source.ts",
    workspaceKey: "/fixture",
    reason: "stale_read",
    invalidatedEntries: 1,
  };
  assert.deepEqual(parseReadFileStateInvalidation({ readFileStateInvalidation: valid }), valid);
  for (const change of [
    { schemaVersion: 2 },
    { path: "" },
    { workspaceKey: " " },
    { reason: "unknown" },
    { invalidatedEntries: -1 },
    { invalidatedEntries: 0.5 },
  ])
    assert.equal(
      parseReadFileStateInvalidation({ readFileStateInvalidation: { ...valid, ...change } }),
      undefined,
    );
  assert.equal(
    parseReadFileStateInvalidation({ error: "Read it first before writing to it." }),
    undefined,
  );
});
