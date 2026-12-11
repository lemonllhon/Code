import assert from "node:assert/strict";
import test from "node:test";
import { appSettingsSchema, buildProjectContextSnapshot } from "../packages/shared/src/index.js";
import { applyProjectMutation } from "../packages/services/src/domains/settings/app-settings/projectMutations.js";

const project = {
  id: "base",
  name: "Direct",
  primaryFolderPath: "/a",
  sourceFolderPaths: ["/a", "/b"],
};
const command = {
  type: "setCombinationRule" as const,
  projectId: project.id,
  operationId: "rule",
  expectedRevision: 0,
  content: "Check contracts",
  memberIds: ["legacy-1"],
};

test("first rule save migrates legacy member selections and round-trips through settings", async () => {
  const settings = appSettingsSchema.parse({ localProjects: [project] });
  const { result, next } = await applyProjectMutation(settings, command);
  assert.equal(result.status, "applied", result.reason);
  const restored = appSettingsSchema.parse(next);
  const snapshot = buildProjectContextSnapshot(restored, { workspacePath: "/a" })!;
  assert.equal(snapshot.combinationRule, command.content);
  assert.equal(snapshot.combinationRuleMembers?.[0]?.id, snapshot.members[1]?.memberId);
  assert.notEqual(snapshot.members[1]?.memberId, "legacy-1");
  assert.deepEqual((await applyProjectMutation(restored, command)).result, result);
  const shrink = {
    type: "save" as const,
    projectId: project.id,
    operationId: "shrink",
    expectedRevision: 1,
    project: { ...project, sourceFolderPaths: ["/a"] },
  };
  assert.equal((await applyProjectMutation(restored, shrink)).result.status, "validation_failed");
  const cleared = await applyProjectMutation(restored, {
    ...command,
    expectedRevision: 1,
    operationId: "clear",
    content: "",
    memberIds: [],
  });
  assert.equal(cleared.result.status, "applied");
  const reduced = await applyProjectMutation(cleared.next!, { ...shrink, expectedRevision: 2 });
  assert.equal(reduced.result.status, "applied");
  assert.equal(reduced.result.project?.combinationRule, undefined);
});

test("single-directory and archived projects reject rule writes", async () => {
  for (const candidate of [
    { ...project, sourceFolderPaths: ["/a"] },
    { ...project, archivedAt: 1 },
  ]) {
    const settings = appSettingsSchema.parse({
      projectDefinitions: { version: 1, projects: [candidate] },
    });
    const { next, result } = await applyProjectMutation(settings, {
      ...command,
      memberIds: ["legacy-0"],
    });
    assert.equal(result.status, "validation_failed");
    assert.equal(next, undefined);
  }
});
