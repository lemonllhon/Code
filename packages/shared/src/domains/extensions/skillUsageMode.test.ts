import assert from "node:assert/strict";
import test from "node:test";
import {
  SKILL_USAGE_MODES,
  buildSkillUsageRoi,
  declaredSkillUsageMode,
  resolveSkillUsageMode,
  skillUsageModeSchema,
  buildSkillMarkdown,
} from "./skills-types.js";

test("skill modes preserve legacy enable overrides and validate explicit modes", () => {
  assert.equal(resolveSkillUsageMode(), "auto");
  assert.equal(resolveSkillUsageMode({ enable: true }), "auto");
  assert.equal(resolveSkillUsageMode({ enable: false }), "disabled");
  assert.equal(resolveSkillUsageMode({ mode: "manual", enable: false }), "manual");
  assert.deepEqual(SKILL_USAGE_MODES, ["auto", "on-demand", "manual", "disabled"]);
  for (const mode of SKILL_USAGE_MODES) {
    assert.equal(skillUsageModeSchema.parse(mode), mode);
    assert.equal(resolveSkillUsageMode({ mode }), mode);
  }
  assert.equal(skillUsageModeSchema.safeParse("sometimes").success, false);
});

test("on-demand declarations stay out of auto cost and never widen an explicit manual declaration", () => {
  const declaration = "lcode-usage-mode: on-demand";
  assert.equal(declaredSkillUsageMode(declaration + " # enabled\r\n"), "on-demand");
  assert.equal(declaredSkillUsageMode(declaration + "\ndisable-model-invocation: true"), "manual");
  for (const ignored of [
    "metadata:\n  " + declaration,
    "# " + declaration,
    declaration + "-other",
    declaration + "#no-space",
    "lcode-usage-mode: false",
  ])
    assert.equal(declaredSkillUsageMode(ignored), "auto");
  const content = buildSkillMarkdown({
    name: "review",
    description: "Test",
    body: "Review",
    mode: "on-demand",
  });
  assert.equal(declaredSkillUsageMode(content.split("---")[1] ?? null), "on-demand");
  const roi = buildSkillUsageRoi(
    { name: "review", description: "Test", mode: "on-demand", enabled: true },
    undefined,
  );
  assert.equal(roi.promptTokenCost, 0);
  assert.equal(roi.isZeroUseAuto, false);
});
