import assert from "node:assert/strict";
import test from "node:test";
import { resolveSkillUsageMode, skillUsageModeSchema } from "./skills-types.js";

test("skill modes preserve legacy enable overrides and validate explicit modes", () => {
  assert.equal(resolveSkillUsageMode(), "auto");
  assert.equal(resolveSkillUsageMode({ enable: true }), "auto");
  assert.equal(resolveSkillUsageMode({ enable: false }), "disabled");
  assert.equal(resolveSkillUsageMode({ mode: "manual", enable: false }), "manual");
  for (const mode of ["auto", "manual", "disabled"] as const) {
    assert.equal(skillUsageModeSchema.parse(mode), mode);
    assert.equal(resolveSkillUsageMode({ mode }), mode);
  }
  assert.equal(skillUsageModeSchema.safeParse("sometimes").success, false);
});
