import assert from "node:assert/strict";
import test from "node:test";
import { buildContextManagementSection } from "./dynamic-sections.js";
import { createSubagentContextBuilder } from "../subagent/context-builder.js";
import { buildExploreAgentPrompt } from "../subagent/explore.js";

test("main and child share focused investigation and preserve explicit full-read requirements", () => {
  const child = createSubagentContextBuilder({
    agentPrompt: "Read-only investigation",
    envInfo: {
      cwd: "/fixture",
      platform: "linux",
      shell: "bash",
      osVersion: "fixture",
      nodeVersion: "24",
    },
  }).build();
  const main = buildContextManagementSection().content;
  const text = child.sections.map((s) => s.content).join("\n");
  for (const value of ["# Focused execution", "120–200", "Glob", "Grep", "explicitly requested"]) {
    assert.ok(main.includes(value), value);
    assert.ok(text.includes(value), value);
  }
});

test("Explore uses scoped structured search regardless of embedded shell support", () => {
  for (const embeddedSearchEnabled of [true, false]) {
    const text = buildExploreAgentPrompt({ embeddedSearchEnabled });
    assert.match(text, /Glob.*Grep|Grep.*Glob/s);
    assert.doesNotMatch(text, /Use `find` via Bash for broad/);
    assert.match(text, /remaining question/i);
  }
});
