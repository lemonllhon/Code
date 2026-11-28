import assert from "node:assert/strict";
import test from "node:test";
import {
  CompactTrigger,
  SessionEventType,
  createFileSystemError,
  type FileSystemPort,
} from "@lcode/contracts";
import { compactActiveConversation } from "./compact-active.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";

function fixture(readTextFile: FileSystemPort["readTextFile"]) {
  const { runtime, model, storedEvents } = createMockRuntime({}, undefined, undefined, {
    fileSystemPort: { readTextFile } as FileSystemPort,
  });
  for (let i = 0; i < 4; i++) {
    runtime.messageHistory.addUser(`fixture question ${i}`);
    runtime.messageHistory.addAssistant(`fixture answer ${i}`);
  }
  return {
    runtime,
    storedEvents,
    compact: (abortSignal?: AbortSignal) =>
      compactActiveConversation.call(runtime, undefined, runtime.rootTraceContext, [], {
        model,
        trigger: CompactTrigger.Auto,
        abortSignal,
      }),
  };
}

for (const scenario of [
  "permission_denied",
  "is_directory",
  "io_error",
  "truncated",
  "complete",
] as const) {
  test(`auto compact commits one summary with ${scenario} optional plan file`, async (t) => {
    const { runtime, storedEvents, compact } = fixture(async ({ path }) => {
      if (scenario !== "truncated" && scenario !== "complete") {
        throw createFileSystemError({ code: scenario, message: "optional file unavailable" });
      }
      const content = "plan file fixture";
      return {
        path,
        content,
        encoding: "utf8",
        bytesRead: content.length,
        sizeBytes: content.length + (scenario === "truncated" ? 10 : 0),
        truncated: scenario === "truncated",
      };
    });
    t.after(() => runtime.beginShutdown());
    const result = await compact();
    assert.equal(result.outcome, "compacted");
    assert.equal(
      storedEvents.filter((event) => event.type === SessionEventType.ModelRequest).length,
      1,
    );
    assert.equal(
      storedEvents.filter((event) => event.type === SessionEventType.CompactBoundary).length,
      1,
    );
    assert.equal(
      JSON.stringify(result.entries).includes("plan file fixture"),
      scenario === "complete",
    );
  });
}

for (const scenario of ["user-cancelled", "invalid_limit", "persist-failed"] as const) {
  test(`compact preserves history and publishes no boundary after ${scenario}`, async (t) => {
    const controller = new AbortController();
    const readFailure = createFileSystemError({
      code: scenario === "invalid_limit" ? "invalid_limit" : "permission_denied",
      message: scenario,
    });
    const persistFailure = new Error("session store failed");
    const { runtime, storedEvents, compact } = fixture(async () => {
      if (scenario === "user-cancelled") controller.abort();
      throw readFailure;
    });
    t.after(() => runtime.beginShutdown());
    if (scenario === "persist-failed") {
      runtime.persistCompactSummary = async () => {
        throw persistFailure;
      };
    }
    const original = JSON.stringify(runtime.messageHistory.borrowReadOnlyRuntimeEntries());
    await assert.rejects(compact(controller.signal), (error) =>
      scenario === "user-cancelled"
        ? controller.signal.aborted
        : error === (scenario === "invalid_limit" ? readFailure : persistFailure),
    );
    assert.equal(JSON.stringify(runtime.messageHistory.borrowReadOnlyRuntimeEntries()), original);
    assert.equal(
      storedEvents.some((event) => event.type === SessionEventType.CompactBoundary),
      false,
    );
  });
}
