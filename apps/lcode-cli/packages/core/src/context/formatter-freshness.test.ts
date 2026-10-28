import assert from "node:assert/strict";
import test from "node:test";
import { buildContextManagementSection } from "./dynamic-sections.js";
import { editToolEntry } from "../tool/handlers/edit.js";
import { writeToolEntry } from "../tool/handlers/write.js";
import { readToolEntry } from "../tool/handlers/read.js";
test("write receipts and read guidance qualify freshness after formatter or another writer", () => {
  for (const tool of [editToolEntry, writeToolEntry]) {
    const text = String(tool.formatModelContent!({ filePath: "/fixture.ts", type: "update" }));
    assert.match(text, /formatter/i);
    assert.match(text, /re.?read|Read/i);
    assert.doesNotMatch(text, /no need to Read it back\)/);
  }
  assert.match(readToolEntry.metadata.description!, /formatter/i);
  assert.match(buildContextManagementSection().content, /format.*complet|await.*format/is);
});
