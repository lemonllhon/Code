import assert from "node:assert/strict";
import test from "node:test";
import { CoreErrorType, createCoreError } from "@lcode/contracts";
import { startPromptTurn } from "./prompt-turn.js";
import type { V4CommandLogger, V4SessionRecordView } from "./types.js";

for (const cancelled of [true, false]) {
  test(`V4 prompt completion logs ${cancelled ? "typed cancellation as info" : "untyped errors as warn"} and clears state`, async () => {
    const done = Promise.withResolvers<never>();
    const logs: { level: string; message: string; fields?: Record<string, unknown> }[] = [];
    const logger: V4CommandLogger = {
      info: (message, fields) => {
        logs.push({ level: "info", message, fields });
      },
      warn: (message, fields) => {
        logs.push({ level: "warn", message, fields });
      },
    };
    const record = {
      persistence: "immediate",
      app: {
        sessionId: "session-fixture",
        sendInput: async () => ({ kind: "started", completion: done.promise }),
      },
    } as unknown as V4SessionRecordView;
    const result = await startPromptTurn({ getRecord: () => record, logger }, record, {
      content: "input",
      inputId: "input-fixture",
    });
    // 文本看起来像取消也不能冒充结构化取消；故障应继续保留 warn。
    done.reject(
      cancelled
        ? createCoreError(CoreErrorType.TurnCancelled, "PRIVATE_ABORT_REASON")
        : new Error("Turn was cancelled."),
    );
    await result.completion;
    assert.equal(logs.at(-1)?.level, cancelled ? "info" : "warn");
    assert.match(logs.at(-1)!.message, cancelled ? /cancelled/ : /failed/);
    assert.equal(record.activeAutomationId, undefined);
    if (cancelled) assert.ok(!JSON.stringify(logs).includes("PRIVATE_ABORT_REASON"));
  });
}
