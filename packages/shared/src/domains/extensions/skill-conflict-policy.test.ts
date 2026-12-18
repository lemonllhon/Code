import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SKILL_CONFLICT_POLICY,
  detectSkillNameConflicts,
  resolvePreferredSkillCandidate,
} from "./skill-conflict-policy.js";

test("X10 skill conflict policy resolves workspace/user/plugin precedence and explicit pinned paths", () => {
  const candidates = [
    { name: "Deploy", path: "/plugins/a/skills/deploy/SKILL.md", scope: "plugin" as const },
    { name: "deploy", path: "/home/u/.lcode/skills/deploy/SKILL.md", scope: "user" as const },
    { name: "deploy", path: "/repo/.lcode/skills/deploy/SKILL.md", scope: "workspace" as const },
    { name: "unique", path: "/repo/.lcode/skills/unique/SKILL.md", scope: "workspace" as const },
  ];

  const defaultConflicts = detectSkillNameConflicts(candidates, DEFAULT_SKILL_CONFLICT_POLICY);
  assert.equal(defaultConflicts.length, 1);
  assert.equal(defaultConflicts[0]?.winnerPath, "/repo/.lcode/skills/deploy/SKILL.md");
  assert.equal(defaultConflicts[0]?.resolvedBy, "strategy");

  const userFirst = resolvePreferredSkillCandidate(candidates.slice(0, 3), {
    strategy: "user-first",
    preferredPaths: {},
  });
  assert.equal(userFirst?.winner.scope, "user");

  const pluginFirst = resolvePreferredSkillCandidate(candidates.slice(0, 3), {
    strategy: "plugin-first",
    preferredPaths: {},
  });
  assert.equal(pluginFirst?.winner.scope, "plugin");

  const pinned = resolvePreferredSkillCandidate(candidates.slice(0, 3), {
    strategy: "workspace-first",
    preferredPaths: { deploy: "/plugins/a/skills/deploy/SKILL.md" },
  });
  assert.equal(pinned?.winner.scope, "plugin");
  assert.equal(pinned?.resolvedBy, "pinned");
});
