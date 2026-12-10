import assert from "node:assert/strict";
import test from "node:test";
import { groupSessionMigrationCandidates } from "./sessionMigrationGroups.js";

test("source project identity groups multiple roots and separates shared roots even with identical labels", () => {
  const candidates = [
    {
      sessionId: "one",
      workspacePath: "/front",
      sourceProject: { id: "a", name: "Product", workspacePaths: ["/front", "/back"] },
    },
    {
      sessionId: "two",
      workspacePath: "/back",
      sourceProject: { id: "a", name: "Product", workspacePaths: ["/front", "/back"] },
    },
    {
      sessionId: "other",
      workspacePath: "/front",
      sourceProject: { id: "b", name: "Product", workspacePaths: ["/front"] },
    },
  ].map((candidate) => ({
    ...candidate,
    provider: "codex" as const,
    sourcePath: "fixture",
    updatedAt: 1,
  }));
  const groups = groupSessionMigrationCandidates(candidates);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0]!.workspacePaths, ["/front", "/back"]);
  assert.deepEqual(groups[0]!.sessionIds, ["one", "two"]);
  assert.deepEqual(groups[1]!.sessionIds, ["other"]);
  assert.notEqual(groups[0]!.key, groups[1]!.key);
});
