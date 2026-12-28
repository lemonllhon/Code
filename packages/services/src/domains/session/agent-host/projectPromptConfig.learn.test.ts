import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { projectContextForDefinition } from "@lcode/shared";
import { createPromptFileOperations } from "#src/foundation/file/promptFiles.js";
import { handleProjectPromptConfig } from "./projectPromptConfig.js";

const workspace = { workspacePath: "/primary", workspaceKey: "/primary" };
const sessionId = "learn-session";
const noSettings = async () => {
  throw new Error("No settings owner");
};

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "learn-host-review-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return createPromptFileOperations(join(root, "library.json"));
}

test("directory review distinguishes empty, partial and unavailable member suggestions", async (t) => {
  const files = await fixture(t);
  const frozen = projectContextForDefinition(
    {
      id: "review",
      name: "Review",
      primaryFolderPath: workspace.workspacePath,
      sourceFolderPaths: [workspace.workspacePath, "/overflow", "/empty", "/offline"],
    },
    workspace,
  );
  const pending = Array.from({ length: 21 }, (_, index) => ({
    id: String(index),
    text: "Check " + index,
    count: 2,
  }));
  type Files = Parameters<typeof handleProjectPromptConfig>[2];
  const inspect = async (readRuleSuggestions?: Files["readRuleSuggestions"]) => {
    const result = await handleProjectPromptConfig(
      { action: "inspect", sessionId },
      workspace,
      { ...files, readRuleSuggestions, readInstructionFile: noSettings },
      noSettings,
      () => {},
      { frozen },
    );
    return (result.snapshot.directoryRules as { members: Record<string, unknown>[] }).members;
  };
  const members = await inspect(async ({ directory }) => {
    if (directory === "/offline") throw new Error("Internal details");
    const count = directory === "/empty" ? 0 : directory === "/overflow" ? 21 : 20;
    return { enabled: true, pending: pending.slice(0, count) };
  });
  assert.deepEqual(
    members.map((m) => [
      m.workspacePath,
      m.pendingSuggestionsStatus,
      m.pendingSuggestionCount,
      m.hasMore,
      m.pendingSuggestions,
    ]),
    [
      ["/primary", "available", 20, false, pending.slice(0, 20)],
      ["/overflow", "available", 21, true, pending.slice(0, 20)],
      ["/empty", "available", 0, false, []],
      ["/offline", "unavailable", undefined, undefined, []],
    ],
  );
  assert.doesNotMatch(JSON.stringify(members), /Internal details/);
  for (const member of await inspect()) {
    assert.equal(member.pendingSuggestionsStatus, "unavailable");
    assert.deepEqual(member.pendingSuggestions, []);
    assert.equal(Object.hasOwn(member, "pendingSuggestionCount"), false);
    assert.equal(Object.hasOwn(member, "hasMore"), false);
  }
});

test("prompt creation only skips active exact matches in the addressed scope at the current revision", async (t) => {
  const files = await fixture(t);
  const inspect = () =>
    handleProjectPromptConfig(
      { sessionId, action: "inspect", target: "prompt" },
      workspace,
      files,
      noSettings,
      () => {},
    );
  const apply = (expectedRevision: string, changes: Record<string, unknown>) =>
    handleProjectPromptConfig(
      { sessionId, action: "apply", target: "prompt", expectedRevision, changes },
      workspace,
      files,
      noSettings,
      () => {},
    );
  const shared = { title: "Review", content: "Check inputs" };
  const scoped = { ...shared, scope: "project" };
  await files.changePromptLibrary({
    expectedRevision: (await files.readPromptLibrary()).revision,
    change: { kind: "savePrompt", ...shared, folders: [], project: "/other" },
  });
  const before = await inspect();
  const created = await apply(before.revision, scoped);
  assert.notEqual(created.revision, before.revision);
  const own = (await files.readPromptLibrary()).prompts.find(
    (p) => p.project === workspace.workspaceKey,
  );
  assert.ok(own);
  await assert.rejects(apply(before.revision, scoped), /revision conflict/i);
  assert.deepEqual(await apply(created.revision, { ...scoped, folders: [] }), created);
  const changed = await apply(created.revision, { id: own.id, content: "Updated" });
  const newest = await apply(changed.revision, { ...scoped, content: "Updated" });
  assert.deepEqual(newest, changed);
  const differentContent = await apply(changed.revision, scoped);
  assert.notEqual(differentContent.revision, changed.revision);
  const archived = await apply(differentContent.revision, { id: own.id, archive: true });
  const recreated = await apply(archived.revision, { ...scoped, content: "Updated" });
  assert.notEqual(recreated.revision, archived.revision);
  const grouped = await apply(recreated.revision, { ...scoped, folders: ["QA"] });
  const otherGroup = await apply(grouped.revision, { ...scoped, folders: ["QA", "Doc"] });
  assert.notEqual(otherGroup.revision, grouped.revision);
  assert.deepEqual(await apply(otherGroup.revision, { ...scoped, folders: ["QA"] }), otherGroup);
  const global = await apply(otherGroup.revision, shared);
  assert.notEqual(global.revision, otherGroup.revision);
  assert.deepEqual(await apply(global.revision, { ...shared, scope: "shared" }), global);
  const renamed = await apply(global.revision, { ...shared, title: "Other" });
  assert.notEqual(renamed.revision, global.revision);
  const prompts = (await files.readPromptLibrary()).prompts;
  assert.equal(prompts.length, 8);
  assert.equal(prompts.find((p) => p.id === own.id)?.archived, true);
  assert.equal(prompts.find((p) => p.id === own.id)?.versions.length, 2);
  assert.equal(prompts.filter((p) => p.project === "/other").length, 1);
});
