import assert from "node:assert/strict";
import test from "node:test";
import type { ExecutionSetSnapshot } from "@lcode/shared";
import { executionSetManagementSessions } from "./executionSetManagement.js";

test("management includes released and archived chats without duplicating their shared resource", () => {
  const snapshot = {
    sessions: [
      { sessionId: "first", operationId: "a", status: "attached" },
      { sessionId: "second", operationId: "b", status: "attaching" },
      { sessionId: "released", operationId: "c", status: "released" },
    ],
    archiveSessionIds: ["released", "archived", "archived"],
  } as ExecutionSetSnapshot;
  assert.deepEqual(
    executionSetManagementSessions(snapshot).map(({ sessionId, status }) => ({
      sessionId,
      status,
    })),
    [
      { sessionId: "first", status: "attached" },
      { sessionId: "second", status: "attaching" },
      { sessionId: "released", status: "released" },
      { sessionId: "archived", status: "archived" },
    ],
  );
});
