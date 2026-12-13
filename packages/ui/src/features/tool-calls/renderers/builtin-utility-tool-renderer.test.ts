import assert from "node:assert/strict";
import test from "node:test";
import { isBuiltinUtilityToolCall } from "./BuiltinUtilityToolRenderer.js";

test("BuiltinUtilityToolRenderer recognizes MemoryMaintenance and ManagePromptConfig", () => {
  assert.equal(
    isBuiltinUtilityToolCall({
      toolId: "t1",
      toolName: "MemoryMaintenance",
      kind: "MemoryMaintenance",
      title: "MemoryMaintenance",
      status: "completed",
      input: { action: "read", fileName: "MEMORY.md" },
    } as never),
    true,
  );
  assert.equal(
    isBuiltinUtilityToolCall({
      toolId: "t2",
      toolName: "ManagePromptConfig",
      kind: "ManagePromptConfig",
      title: "ManagePromptConfig",
      status: "completed",
      input: { action: "inspect", target: "prompt" },
    } as never),
    true,
  );
});
