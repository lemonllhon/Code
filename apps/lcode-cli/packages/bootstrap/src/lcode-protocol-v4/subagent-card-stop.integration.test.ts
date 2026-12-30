import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentRuntime } from "@lcode/core";
import {
  createSessionId,
  createInMemorySessionEventStore,
  SessionEventType,
  type Model,
  type SessionEvent,
} from "@lcode/contracts";
import { commandPayloadSchemas, parseCommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import { interactionBackgroundHandlers } from "./commands/handlers/interaction-background.js";
import type { V4CommandCoreHost } from "./commands/types.js";
import { ProductProjection } from "./product-projection.js";

test("stopSubagentAttempt requires both identities; legacy cancel has no attempt", () => {
  const schema = commandPayloadSchemas.stopSubagentAttempt;
  assert.ok(schema);
  assert.equal(schema.safeParse({ workId: "47" }).success, false);
  assert.equal(schema.safeParse({ expectedAttempt: "life" }).success, false);
  assert.deepEqual(
    commandPayloadSchemas.cancelBackgroundWork.parse({ workId: "47", expectedAttempt: "life" }),
    { workId: "47" },
  );
});

test(
  "card stop fences #47 without restarting #48/#49 or interrupting the parent turn",
  { timeout: 30000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-card-stop-"));
    const sessionId = createSessionId();
    const events: SessionEvent[] = [];
    const ready = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const lanes = ["47", "48", "49"];
    const starts: string[] = [];
    const finished: string[] = [];
    const aborted: string[] = [];
    const parentInputs: string[] = [];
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
    } as unknown as Model;
    model.generateText = async (req) => {
      const user = JSON.stringify(req.messages.findLast((m) => m.role === "user")?.content);
      const lane = lanes.find((n) => user?.includes("child-prompt-" + n));
      if (!lane) {
        parentInputs.push(JSON.stringify(req.messages.filter((m) => m.role === "tool")));
        if (parentInputs.length === 1)
          return {
            text: "",
            finishReason: "tool-calls",
            usage: {},
            toolCalls: lanes.map((n) => ({
              id: "call-" + n,
              name: "Agent",
              input: {
                description: "#" + n,
                prompt: "child-prompt-" + n,
                subagent_type: "Explore",
              },
            })),
          };
        return { text: "parent finished", finishReason: "stop", usage: {} };
      }
      starts.push(lane);
      if (lanes.every((n) => starts.includes(n))) ready.resolve();
      const cancelled = Promise.withResolvers<void>();
      const onAbort = () => {
        aborted.push(lane);
        cancelled.resolve();
      };
      assert.ok(req.abortSignal);
      req.abortSignal.addEventListener("abort", onAbort, { once: true });
      try {
        await Promise.race([release.promise, cancelled.promise]);
        req.abortSignal.throwIfAborted();
        finished.push(lane);
        return { text: "original-result-" + lane, finishReason: "stop", usage: {} };
      } finally {
        req.abortSignal.removeEventListener("abort", onAbort);
      }
    };
    const projection = new ProductProjection(sessionId, "epoch");
    const runtime = new AgentRuntime(
      sessionId,
      {
        workingDirectory: root,
        workspacePath: root,
        modelSelection: model,
        mode: "yolo",
        modelStreaming: "off",
        compact: { enabled: false },
        memory: { enabled: false },
        mcp: { enabled: false },
        titleGeneration: { enabled: false },
        subagents: { enabled: true, outputRootDir: root },
        toolAllowlist: ["Agent"],
      },
      {
        modelFactory: () => model,
        eventStore: createInMemorySessionEventStore(),
        eventSink: {
          onSessionEvent: async (e) => {
            if (e.sessionId === sessionId) {
              events.push(e);
              projection.applyEvent(e);
            }
          },
        },
      },
    );
    const turn = runtime.executeTurn("launch three children", undefined, { abortSignal: t.signal });
    try {
      await Promise.race([
        ready.promise,
        turn.then(() => assert.fail("turn ended before three children were running")),
      ]);
      const card = projection
        .getSnapshot()
        .subagents?.running.find((item) => item.toolCallId === "call-47");
      assert.ok(card?.agentId && card.stopAttempt, "live card must identify its real execution");
      const replay = new ProductProjection(sessionId, "epoch");
      replay.beginHydrationReplay();
      for (const event of events) replay.applyHydrationEvent(event);
      replay.completeHydrationReplay();
      const manifest = replay.getSnapshot().subagents!;
      replay.seedSubagents({
        ...manifest,
        running: manifest.running.map(({ stopAttempt: _attempt, ...item }) => item),
      });
      assert.deepEqual(
        replay.getSnapshot().subagents?.running,
        projection.getSnapshot().subagents?.running,
      );
      const host = {
        getRecord: (id: string) => (id === sessionId ? { app: runtime } : undefined),
      } as unknown as V4CommandCoreHost;
      let commandNumber = 0;
      const cancel = (
        expectedAttempt: string,
        targetSession = String(sessionId),
        workId = card.agentId,
      ) => {
        const parsed = parseCommandEnvelope({
          commandId: String(++commandNumber),
          clientId: "operator",
          issuedAt: 1,
          sessionId: targetSession,
          type: "stopSubagentAttempt",
          payload: { workId, expectedAttempt },
        });
        assert.ok(parsed.ok);
        return interactionBackgroundHandlers.stopSubagentAttempt(host, parsed.envelope);
      };
      await assert.rejects(cancel(card.stopAttempt, "other-session"), {
        name: "V4SessionNotFoundError",
      });
      await assert.rejects(cancel(card.stopAttempt, sessionId, "unknown-task"), {
        reasonCode: "fault.command.backgroundWorkCancelRejected.not_found",
      });
      await assert.rejects(cancel("stale-attempt"));
      assert.deepEqual(aborted, []);
      await cancel(card.stopAttempt);
      await assert.rejects(cancel(card.stopAttempt));
      assert.deepEqual(aborted, ["47"]);
      assert.deepEqual(finished, []);
      const remaining = projection.getSnapshot().subagents?.running;
      assert.deepEqual(
        remaining,
        manifest.running.filter((item) => item.agentId !== card.agentId),
      );
      const stoppedRow = projection
        .getSnapshot()
        .rows.window.find((row) => row.kind === "subagent" && row.agentId === card.agentId);
      assert.ok(
        stoppedRow?.kind === "subagent" &&
          stoppedRow.status === "cancelled" &&
          stoppedRow.stopAttempt === undefined,
      );
      release.resolve();
      assert.equal((await turn).response, "parent finished");
      assert.deepEqual(starts.sort(), lanes);
      assert.deepEqual(finished.sort(), ["48", "49"]);
      assert.equal(parentInputs.length, 2);
      for (const n of ["48", "49"])
        assert.equal(parentInputs[1]!.split("original-result-" + n).length - 1, 1);
      for (const n of lanes) {
        const terminal = events.filter(
          (e) =>
            e.type === SessionEventType.SubagentStopped &&
            (e.payload as { parentToolCallId?: string }).parentToolCallId === "call-" + n,
        );
        assert.deepEqual(
          terminal.map((e) => (e.payload as { status: string }).status),
          [n === "47" ? "stopped" : "completed"],
        );
      }
      assert.equal(events.filter((e) => e.type === SessionEventType.TurnStarted).length, 1);
      assert.equal(events.filter((e) => e.type === SessionEventType.TurnComplete).length, 1);
      assert.ok(!events.some((e) => e.type === SessionEventType.BackgroundTaskCompleted));
    } finally {
      release.resolve();
      await turn.catch(() => undefined);
      runtime.beginShutdown();
      await runtime.drainSessionStoreDependentCloseWork();
      await rm(root, { recursive: true, force: true });
    }
  },
);
