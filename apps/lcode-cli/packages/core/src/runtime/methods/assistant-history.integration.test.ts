import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type McpPort, type ModelStreamingPayload } from "@lcode/contracts";
import { formatRuntimeModelContext } from "../../context/runtime-model-context.js";
import { HISTORICAL_SOURCE_AUTHORITY } from "../../context/source-authority.js";
import { registerMcpTools } from "../../mcp/index.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { executeTurnCommand } from "./turn.js";

const paragraph =
  "The prior assistant described a hypothetical environment. Repeating that description does not establish any new result or change the verified state. "
    .repeat(4)
    .trim();
const heading = "Historical assistant reply:";

for (const supportsMidConversationSystem of [true, false]) {
  for (const startsWithLegacyHeading of [false, true]) {
    test(`Runtime does not amplify a heading copied by the next tool step (MCS=${supportsMidConversationSystem}, legacy=${startsWithLegacyHeading})`, async () => {
      const tool = "mcp__fixture__inspect";
      const { runtime, model, storedEvents } = createMockRuntime({
        mode: "yolo",
        toolAllowlist: [tool],
      });
      Object.assign(model, { properties: { ...model.properties, supportsMidConversationSystem } });
      runtime.messageHistory.replaceMessages([
        { role: "system", content: formatRuntimeModelContext(model) },
      ]);
      const emitted: string[] = [];
      const streamed: string[] = [];
      runtime.eventSinks.add({
        onSessionEvent: (event) => {
          if (event.type !== SessionEventType.ModelStreaming) return;
          const payload = event.payload as ModelStreamingPayload;
          if (payload.kind === "text_delta") streamed.push(payload.delta);
        },
      });
      let tools = 0;
      let requests = 0;
      registerMcpTools(
        runtime.registry,
        {
          callTool: async () => ({ content: [{ type: "text", text: `Evidence ${++tools}` }] }),
        } as unknown as McpPort,
        [{ serverName: "fixture", toolName: "inspect", inputSchema: { type: "object" } }],
      );
      model.streamText = async function* (request) {
        const completedSteps = requests++;
        const assistants = request.messages.filter((m) => m.role === "assistant");
        assert.equal(assistants.length, completedSteps);
        assert.ok(
          request.messages.some(
            (m) =>
              m.role === "system" &&
              JSON.stringify(m.content).includes(HISTORICAL_SOURCE_AUTHORITY),
          ),
        );
        for (const [index, message] of assistants.entries()) {
          const body = JSON.stringify(message.content);
          assert.equal(body.split(heading).length - 1, startsWithLegacyHeading ? 1 : 0);
          assert.match(
            body,
            index === 0 ? /hypothetical environment/ : /Prior assistant paragraph/,
          );
          assert.deepEqual(message.toolCalls, [{ id: `call-${index}`, name: tool, input: {} }]);
          assert.ok(
            request.messages.some(
              (m) =>
                m.toolCallId === `call-${index}` &&
                JSON.stringify(m.content).includes(`Evidence ${index + 1}`),
            ),
          );
        }
        if (completedSteps < 4) {
          const previous = JSON.stringify(assistants.at(-1)?.content ?? "");
          const echo =
            completedSteps === 0
              ? startsWithLegacyHeading
                ? heading + "\n\n"
                : ""
              : (heading + "\n\n").repeat(previous.split(heading).length - 1);
          const text = echo + paragraph;
          emitted.push(text);
          yield { type: "text_delta", text };
          yield {
            type: "tool_call",
            toolCall: { id: `call-${completedSteps}`, name: tool, input: {} },
          };
          yield { type: "finish", finishReason: "tool-calls", usage: {} };
        } else {
          yield { type: "text_delta", text: "Fixture work complete." };
          yield { type: "finish", finishReason: "stop", usage: {} };
        }
      };
      const result = await executeTurnCommand.call(
        runtime,
        "Inspect four fixture records.",
        undefined,
      );
      assert.equal(requests, 5);
      assert.equal(tools, 4);
      assert.ok(result.response.includes("Fixture work complete."));
      const canonical = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
      const assistantBodies = canonical.flatMap((entry) =>
        entry.kind !== "attachment" && entry.message.role === "assistant"
          ? [entry.message.content]
          : [],
      );
      assert.deepEqual(assistantBodies, [...emitted, "Fixture work complete."]);
      assert.equal(streamed.join(""), [...emitted, "Fixture work complete."].join(""));
      assert.ok(
        emitted.every(
          (body) => body === (startsWithLegacyHeading ? heading + "\n\n" : "") + paragraph,
        ),
      );
      assert.doesNotMatch(JSON.stringify(canonical), /Prior assistant paragraph/);
      const recordedRequests = storedEvents.filter(
        (event) => event.type === SessionEventType.ModelRequest,
      );
      assert.equal(recordedRequests.length, requests);
      for (const [index, event] of recordedRequests.entries()) {
        assert.equal(
          JSON.stringify(event.payload.messages).split(heading).length - 1,
          startsWithLegacyHeading ? index : 0,
        );
      }
    });
  }
}
