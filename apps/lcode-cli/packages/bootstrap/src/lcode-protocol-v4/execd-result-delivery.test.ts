import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, unknownExecutionResult, type SessionEvent } from "@lcode/contracts";
import {
  builtInTools,
  createToolExecutor,
  createToolRegistry,
  PermissionService,
} from "@lcode/core";
import {
  applyConversationDeltas,
  conversationSnapshotSchema,
  type ConversationSnapshot,
} from "@lcode/shared/lcode-protocol-v4";
import { ConversationTopicPublisher } from "./conversation-topic-publisher.js";

for (const profile of ["continuous", "replayable"] as const) {
  for (const toolName of ["Bash", "LSP"] as const)
    test(`${profile} delivers and restores one ${toolName} result`, async () => {
      const registry = createToolRegistry();
      registry.register(builtInTools.find((tool) => tool.metadata.name === toolName)!);
      const facts: SessionEvent[] = [];
      let attempts = 0;
      const executor = createToolExecutor({
        registry,
        sessionId: "session-1" as SessionEvent["sessionId"],
        permissionService: new PermissionService(),
        mode: "yolo",
        getWorkingDirectory: () => process.cwd(),
        emitEvent: async (fact) => {
          facts.push(fact);
        },
        lspPort: {
          async query() {
            attempts++;
            return {
              operation: "hover",
              status: "ok",
              hover: { text: "UserType" },
              truncated: false,
              omitted: 0,
            };
          },
        },
        executionPort: {
          async run() {
            attempts++;
            return unknownExecutionResult("run-test", new Date());
          },
        },
      });
      const input =
        toolName === "Bash"
          ? { command: "echo marker" }
          : { operation: "hover", file_path: "a.ts", line: 1, character: 1 };
      await executor.execute({ id: "command-1", name: toolName, input });
      assert.equal(attempts, 1);
      const publisher = new ConversationTopicPublisher("session-1", "epoch");
      const sub = publisher.subscribeReserved({
        connectionId: "connection",
        deliveryProfile: profile,
      });
      const initial = sub.reservation!.frame;
      sub.reservation!.commit();
      assert.ok(initial.payload.kind === "snapshot");
      const events = [
        { type: SessionEventType.TurnStarted, payload: { turnNumber: 1, input: "fixture" } },
        {
          type: SessionEventType.ToolCallScheduled,
          payload: { toolName, toolCallId: "command-1", input },
        },
        ...facts.filter((fact) => fact.type !== SessionEventType.ToolCallScheduled),
      ];
      for (const [index, fact] of events.entries())
        publisher.ingest({
          ...fact,
          id: `event-${index}`,
          sequenceNumber: index + 1,
          sessionId: "session-1",
          turnId: "turn-1",
          traceId: "trace",
          timestamp: new Date(index),
        } as SessionEvent);
      const check = (snapshot: ConversationSnapshot) => {
        conversationSnapshotSchema.parse(snapshot);
        const rows = snapshot.rows.window.filter((row) => row.kind === "toolCall");
        assert.equal(rows.length, 1);
        const output = rows[0]!.output?.text ?? rows[0]!.error?.message ?? "";
        if (toolName === "LSP") assert.equal(JSON.parse(output).hover.text, "UserType");
        else assert.match(output, /outcome_unknown/);
        assert.equal(attempts, 1);
      };
      const online = publisher.reserveFlush(sub.ack.subscriptionId)!;
      assert.ok(online.frame.payload.kind === "deltas");
      check(applyConversationDeltas(initial.payload.snapshot, online.frame.payload.deltas));
      online.commit();
      const recovery = publisher.resyncReserved(sub.ack.subscriptionId, {
        base: null,
        forceSnapshot: true,
      })!.reservation!;
      assert.ok(recovery.frame.payload.kind === "snapshot");
      check(recovery.frame.payload.snapshot);
      recovery.commit();
    });
}
