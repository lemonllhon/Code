import test from "node:test";
import assert from "node:assert/strict";
import { readFile, glob } from "node:fs/promises";
import {
  resolveSkillCategoryId,
  SKILL_BUILTIN_CATEGORY_IDS,
  skillCategoryActionSchema,
  skillCategoryStateSchema,
  isSkillCategoryNameTaken,
} from "../packages/shared/src/domains/extensions/skill-categories.ts";

test("every shipped SKILL has a default category, user selection wins and never changes mode", async () => {
  let covered = 0;
  for await (const file of glob("apps/lcode-cli/plugins/*/skills/*/SKILL.md")) {
    const source = await readFile(file, "utf8");
    const name = source.match(/^name:\s*["']?([a-z0-9-]+)/mu)?.[1];
    assert.ok(name, file);
    const skill = Object.freeze({ name, scope: "plugin", mode: "manual" });
    const category = resolveSkillCategoryId(skill, []);
    assert.ok(SKILL_BUILTIN_CATEGORY_IDS.includes(category) && category !== "uncategorized", name);
    assert.equal(
      resolveSkillCategoryId({ ...skill, categoryId: "custom:1" }, [
        { id: "custom:1", name: "Mine" },
      ]),
      "custom:1",
    );
    assert.equal(resolveSkillCategoryId({ ...skill, categoryId: "custom:1" }, []), category);
    assert.equal(
      resolveSkillCategoryId({ ...skill, categoryId: "uncategorized" }, []),
      "uncategorized",
    );
    assert.equal(skill.mode, "manual");
    covered++;
  }
  assert.ok(covered >= 16);
  assert.equal(resolveSkillCategoryId({ name: "chatcut-video-editor" }, []), "media");
  for (const name of ["session-projection", "upstream-absorption"])
    assert.equal(resolveSkillCategoryId({ name }, []), "development");
  assert.equal(resolveSkillCategoryId({ name: "public-content-check" }, []), "verification");
  assert.equal(resolveSkillCategoryId({ name: "my-unknown" }, []), "uncategorized");
  assert.equal(resolveSkillCategoryId({ name: "toString" }, []), "uncategorized");
});
test("categories use normalized names and strict action contracts", () => {
  const custom = [{ id: "custom:1", name: "QA" }];
  for (const name of ["qa", " QA ", "ＱＡ", "ALL", "全部", "未分类", "Uncategorized", "开发与调试"])
    assert.equal(isSkillCategoryNameTaken(name, custom), true, name);
  assert.equal(isSkillCategoryNameTaken("qa", custom, "custom:1"), false);
  for (const name of ["  ", "x\ny", "x".repeat(33)])
    assert.equal(skillCategoryActionSchema.safeParse({ type: "create", name }).success, false);
  assert.equal(
    skillCategoryStateSchema.safeParse({ revision: 1, custom: [...custom, ...custom] }).success,
    false,
  );
  for (const id of ["unknown", "development", "__proto__"])
    assert.equal(skillCategoryActionSchema.safeParse({ type: "delete", id }).success, false);
  const create = {
    type: "createSkill",
    name: "ship",
    description: "Send",
    body: "step",
    categoryId: null,
    scope: "user",
    mode: "auto",
  };
  assert.equal(skillCategoryActionSchema.safeParse(create).success, true);
  assert.equal(
    skillCategoryActionSchema.safeParse({ ...create, body: "测".repeat(34000) }).success,
    false,
  );
  for (const change of [
    { name: "build" },
    { name: "aux" },
    { name: "../outside" },
    { name: "bad_1" },
    { description: "one\ntwo" },
    { body: " " },
    { mode: "disabled" },
    { scope: "plugin" },
    { categoryId: "media", newCategoryName: "other" },
  ])
    assert.equal(skillCategoryActionSchema.safeParse({ ...create, ...change }).success, false);
});
