import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  SessionEventType,
  type Logger,
  type SessionEvent,
  type SubagentRunRequest,
} from "@lcode/contracts";
import { createExploreSubagentPort } from "./runner.js";
import { createTurnFailureError } from "../runtime/helpers/turn-errors.js";

for (const background of [false, true]) {
  test(`Agent final failure retains original result and safe parent correlation (background=${background})`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "agent-failure-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const logs: unknown[] = [];
    const events: SessionEvent[] = [];
    const settlements: Promise<void>[] = [];
    const record = (...values: unknown[]) => {
      logs.push(values);
    };
    const logger: Logger = {
      child: () => logger,
      info: record,
      warn: record,
      debug: record,
      error: record,
    };
    const request = {
      agentType: "Explore",
      description: "private description",
      parentToolCallId: "parent-tool",
      prompt: "private prompt",
      sessionId: "parent",
      trace: { traceId: "trace-test" },
      workingDirectory: root,
      workspaceRoot: root,
    } as SubagentRunRequest;
    const failure = createTurnFailureError(
      Object.assign(new Error("private upstream response"), {
        context: {
          reason: "network_error",
          providerCode: "upstream_http2_stream_error",
          retryable: false,
        },
      }),
      undefined,
      "Turn execution failed",
    );
    const port = createExploreSubagentPort({
      logger,
      outputRootDir: root,
      createAgentId: () => "child",
      emitParentEvent: async (event) => {
        events.push(event);
      },
      enqueueParentTaskNotification: () => undefined,
      retainBackgroundRunSettlement: (work) => settlements.push(work),
      runExploreAgent: async (req) => {
        await req.onSessionReady?.();
        throw failure;
      },
    });
    if (background) await port.start!(request);
    else await assert.rejects(port.run(request), (error) => error === failure);
    await Promise.all(settlements);
    assert.ok(port.waitForTask);
    assert.equal((await port.waitForTask("child"))?.error, "private upstream response");
    const terminal = events.find(
      (event) => event.type === SessionEventType.SubagentStopped,
    )?.payload;
    assert.ok(terminal && typeof terminal === "object" && "summaryText" in terminal);
    assert.equal(terminal.summaryText, "network_error");
    assert.match(JSON.stringify(terminal), /parent-tool/);
    assert.doesNotMatch(
      JSON.stringify(logs),
      /private upstream|private prompt|private description/,
    );
    if (background) {
      const entry = logs.find((log) => JSON.stringify(log).includes("subagent.background.failed"));
      for (const field of [
        "trace-test",
        "parent-tool",
        "subagent_child",
        "network_error",
        "upstream_http2_stream_error",
      ])
        assert.ok(JSON.stringify(entry)?.includes(field), field);
    }
  });
}
