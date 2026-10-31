import { createSessionId, createMessageId } from "@lcode/contracts";
import assert from "node:assert/strict";
import test from "node:test";
import { registerCommittedForkBestEffort } from "./v4-bridge-fork-registration.js";
import type {
  LCodeProtocolAgentServerContext,
  LCodeProtocolSessionRecord,
} from "./server-types.js";
import type { registerForkedSession } from "./server-operations.js";

test("V4 post-commit registration explicitly skips the unused legacy snapshot", async () => {
  let snapshot: boolean | undefined;
  const register: typeof registerForkedSession = async (_context, _record, fork, options) => {
    snapshot = options.includeSnapshot;
    return {
      forkedSessionId: fork.forkedSessionId,
      parentSessionId: fork.parentSessionId,
      targetMessageId: fork.targetMessageId,
      targetCheckpointId: fork.targetCheckpointId,
      response: fork.response,
    };
  };
  await registerCommittedForkBestEffort(
    {} as LCodeProtocolAgentServerContext,
    {} as LCodeProtocolSessionRecord,
    {
      forkedSessionId: createSessionId("child"),
      parentSessionId: createSessionId("parent"),
      copiedMessageCount: 0,
      restoredFiles: [],
      targetMessageId: createMessageId("message"),
      response: "fixture",
    } as Parameters<typeof registerForkedSession>[2],
    {
      commandId: "command",
      runtimeConfig: { mode: "build", model: "" },
      inheritLatestTarget: false,
    },
    register,
  );
  assert.equal(snapshot, false);
});
