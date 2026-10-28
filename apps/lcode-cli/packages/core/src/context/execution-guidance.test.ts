import assert from "node:assert/strict";
import test from "node:test";
import { ReadInputJsonSchema } from "@lcode/contracts";
import { buildContextManagementSection } from "./dynamic-sections.js";
import { readToolEntry } from "../tool/handlers/read.js";
import { skillToolEntry } from "../tool/handlers/skill.js";

test("focused execution keeps required checks and scopes evidence gathering without a hard turn limit", () => {
  const text = buildContextManagementSection().content;
  assert.match(text, /confirmed scope/iu);
  assert.match(text, /required specs, tests and checks/iu);
  assert.match(text, /independent.*same response/iu);
  assert.match(text, /new evidence/iu);
  assert.match(text, /still present/iu);
});

test("Read metadata and provider fields consistently support focused ranges and justified whole reads", () => {
  const description = readToolEntry.metadata.description ?? "";
  assert.match(description, /offset.*limit/iu);
  assert.match(description, /short files/iu);
  assert.doesNotMatch(description, /recommended to read the whole file/iu);
  const fields = ReadInputJsonSchema.properties!;
  assert.match(String(fields.offset?.description), /relevant/iu);
  assert.match(String(fields.limit?.description), /relevant/iu);
});

test("required skills precede their operation while allowing progress first and deferring later-stage skills", () => {
  const text = skillToolEntry.metadata.description ?? "";
  assert.match(text, /before.*operation/iu);
  assert.match(text, /brief progress/iu);
  assert.match(text, /stage-specific/iu);
  assert.match(text, /explicit.*instructions/iu);
  assert.doesNotMatch(text, /BEFORE generating any other response/u);
});
