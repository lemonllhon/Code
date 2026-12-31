import assert from "node:assert/strict";
import test from "node:test";
import { shouldShowModelVisionBadge as sharedBadge } from "@lcode/provider";
import { shouldShowModelVisionBadge } from "./modelVisionBadge.js";

test("composer and desktop assistant share the native image-input badge rule", () => {
  assert.equal(shouldShowModelVisionBadge, sharedBadge);
  for (const supportsImage of [false, null, undefined]) {
    assert.equal(sharedBadge("model-with-vision-name", supportsImage), false);
  }
  assert.equal(sharedBadge("glm-5.3", true, { type: "api-key" }), true);
  assert.equal(sharedBadge("GLM-5.3", true, { type: "zhipu-coding-plan-api-key" }), false);
  for (const mode of ["individual-coding-plan", "team-coding-plan", "start-plan"] as const) {
    const access = { type: "zhipu-account" as const, mode };
    assert.equal(sharedBadge("glm-5.3", true, access), false);
    assert.equal(sharedBadge("glm-5.3-flash", true, access), true);
  }
});
