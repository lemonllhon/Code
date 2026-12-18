import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createNodeSkillAdapter } from "./index.js";

test("X10 NodeSkillAdapter honors persistent skill conflict strategy and explicit pinned winner path", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-skill-conflict-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const workspaceSkillDir = join(root, "ws", "dup");
  const userSkillDir = join(root, "usr", "dup");
  await mkdir(workspaceSkillDir, { recursive: true });
  await mkdir(userSkillDir, { recursive: true });

  const wsPath = join(workspaceSkillDir, "SKILL.md");
  const usrPath = join(userSkillDir, "SKILL.md");
  await writeFile(wsPath, "---\nname: dup\ndescription: workspace version\n---\nWORKSPACE_BODY\n");
  await writeFile(usrPath, "---\nname: dup\ndescription: user version\n---\nUSER_BODY\n");

  const roots = [
    { path: join(root, "usr"), scope: "user" as const, source: "zcode" as const, priority: 10 },
    { path: join(root, "ws"), scope: "project" as const, source: "zcode" as const, priority: 20 },
  ];

  const workspaceFirst = createNodeSkillAdapter({
    conflictPolicy: { strategy: "workspace-first", preferredPaths: {} },
  });
  const wsLoaded = await workspaceFirst.loadSkill({ name: "dup", workingDirectory: root, roots });
  assert.equal(wsLoaded.content, "WORKSPACE_BODY");

  const userFirst = createNodeSkillAdapter({
    conflictPolicy: { strategy: "user-first", preferredPaths: {} },
  });
  const usrLoaded = await userFirst.loadSkill({ name: "dup", workingDirectory: root, roots });
  assert.equal(usrLoaded.content, "USER_BODY");

  const pinned = createNodeSkillAdapter({
    conflictPolicy: { strategy: "user-first", preferredPaths: { dup: wsPath } },
  });
  const pinnedLoaded = await pinned.loadSkill({ name: "dup", workingDirectory: root, roots });
  assert.equal(pinnedLoaded.content, "WORKSPACE_BODY");
});
