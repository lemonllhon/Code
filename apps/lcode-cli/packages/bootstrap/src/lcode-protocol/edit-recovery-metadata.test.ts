import assert from "node:assert/strict";
import test from "node:test";
import type { MessageWithParts } from "@lcode/contracts";
import { mapMessageWithParts } from "./message-mapper.js";

for (const status of ["completed", "error"] as const) {
  test(`${status}: App projection strips internal read invalidation without mutating session evidence`, () => {
    const metadata = {
      display: { kind: "fixture" },
      readFileStateInvalidation: {
        schemaVersion: 1,
        path: "/fixture/file.ts",
        workspaceKey: "fixture-identity",
        reason: "old_string_not_found",
        invalidatedEntries: 1,
      },
    };
    const message = {
      info: { id: "assistant", sessionID: "fixture", role: "assistant", time: { created: 1 } },
      parts: [
        {
          id: "part",
          sessionID: "fixture",
          messageID: "assistant",
          type: "tool",
          callID: "edit",
          tool: "Edit",
          state: {
            status,
            input: {},
            output: "fixture",
            error: "Read the file again",
            metadata,
            time: { start: 1, end: 2 },
          },
        },
      ],
    } as unknown as MessageWithParts;
    const mapped = mapMessageWithParts(message);
    const part = mapped.parts.find((value) => value.type === "tool");
    assert.ok(
      part?.type === "tool" && (part.state.status === "error" || part.state.status === "completed"),
    );
    assert.deepEqual(part.state.metadata, { display: metadata.display });
    assert.ok(metadata.readFileStateInvalidation);
    assert.doesNotMatch(JSON.stringify(mapped), /fixture-identity|readFileStateInvalidation/);
  });
}
