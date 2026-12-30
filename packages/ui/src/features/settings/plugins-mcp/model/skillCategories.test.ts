import test from "node:test";
import { skillCreatorMention, skillCreatorTarget } from "./skillCreatorTarget.js";
import assert from "node:assert/strict";
import type { SkillSummary } from "@lcode/shared";
import { projectSkillLibrary } from "./skillCategories.js";
import { resolveSkillDisplayDescription } from "./builtinSkillI18n.js";

const sample = (name: string, pluginName?: string): SkillSummary => ({
  id: name,
  path: "/fixture/" + name + "/SKILL.md",
  name,
  description: "Original",
  body: "Instructions",
  scope: pluginName ? "plugin" : "user",
  pluginName,
  mode: "manual",
  enabled: true,
});
test("search across localized categories and descriptions preserves source grouping and original user text", () => {
  const skill = sample("verifiable-delivery", "lemon-workflow");
  const other = { ...sample("local"), categoryId: "custom:1" };
  const custom = [{ name: "Deploy", id: "custom:1" }];
  const project = (query: string, categoryId: string | null = null) =>
    projectSkillLibrary([skill, other, skill], custom, "zh-CN", query, categoryId);
  assert.equal(project("").count, 2);
  assert.deepEqual(project("测试与验收").skills, [skill]);
  assert.deepEqual(project("模型评估").skills, [skill]);
  assert.deepEqual(project("LEMON-WorkFlow").skills, [skill]);
  assert.deepEqual(project("DEPLOY").skills, [other]);
  assert.equal(project("", "custom:1").count, 1);
  assert.equal(project("", "custom:stale").count, 2);
  assert.equal(project("DEPLOY", "verification").count, 0);
  assert.equal(project("DEPLOY", "verification").total, 1);
  assert.equal(resolveSkillDisplayDescription(sample("verifiable-delivery"), "zh-CN"), "Original");
});

test("AI skill creator qualifies the official mention even if a personal copy comes first", () => {
  const personal = sample("skill-creator");
  const official = {
    ...sample("skill-creator", "skill-creator"),
    id: "official-creator",
    path: "/fixture/official/skills/skill-creator/SKILL.md",
    pluginId: "skill-creator@lcode-plugins-official",
  };
  const mention = skillCreatorMention([personal, official]);
  assert.equal(mention.value, "skill-creator:skill-creator");
  assert.equal(mention.markdown, "[$skill-creator:skill-creator](" + official.path + ")");
  assert.equal(mention.data?.path, official.path);
  const fallback = skillCreatorMention([personal, { ...official, enabled: false }]);
  assert.equal(fallback.value, "skill-creator");
  assert.equal(fallback.markdown, "[$skill-creator](" + personal.path + ")");
  assert.equal(skillCreatorMention([]).markdown, "$skill-creator");
});

test("AI skill creator pins the selected identity and project and never falls back to a different host", () => {
  const target = {
    workspacePath: "/repo",
    workspaceIdentity: " selected ",
    localProjectId: "id-B",
    remoteSessionId: "session-B",
  };
  const resolution = { rpcReady: true, isRemoteTarget: true, remoteSessionId: "session-B" };
  const request = skillCreatorTarget(target, resolution);
  assert.equal(request?.expectedWorkspaceKey, "selected");
  assert.deepEqual(request?.targetWorkspace, {
    workspacePath: "/repo",
    workspaceIdentity: "selected",
    localProjectId: "id-B",
  });
  assert.equal(skillCreatorTarget(target, { ...resolution, rpcReady: false }), null);
  assert.equal(skillCreatorTarget(target, { ...resolution, remoteSessionId: "session-A" }), null);
  assert.equal(skillCreatorTarget({ ...target, workspaceIdentity: undefined }, resolution), null);
  assert.equal(
    skillCreatorTarget(
      { workspacePath: "/repo" },
      { rpcReady: true, isRemoteTarget: false, remoteSessionId: null },
    )?.expectedWorkspaceKey,
    "/repo",
  );
});
