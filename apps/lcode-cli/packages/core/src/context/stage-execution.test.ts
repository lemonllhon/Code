import assert from "node:assert/strict";
import test from "node:test";
import { buildContextManagementSection } from "./dynamic-sections.js";
import { skillToolEntry } from "../tool/handlers/skill.js";

test("stage guidance defers browser manuals but preserves test-design prerequisites and explicit instructions", () => {
  for (const text of [
    buildContextManagementSection().content,
    skillToolEntry.metadata.description!,
  ]) {
    assert.match(text, /browser/i);
    assert.match(text, /test design/i);
    assert.match(text, /explicit/i);
    assert.match(text, /not.*initial|not.*up.front|not.*front.load/is);
  }
});
