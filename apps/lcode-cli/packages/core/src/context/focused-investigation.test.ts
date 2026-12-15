import assert from "node:assert/strict";
import test from "node:test";
import { buildContextManagementSection, buildSessionGuidanceSection } from "./dynamic-sections.js";
import { createContextBuilder } from "./builder.js";
import { createSubagentContextBuilder } from "../subagent/context-builder.js";
import { buildExploreAgentPrompt } from "../subagent/explore.js";
import { createBuiltInExploreAgentProfile } from "../subagent/profile.js";
import { createAgentToolEntry } from "../tool/handlers/agent.js";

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
  assert.ok(!text.includes("# Session-specific guidance"));
});

test("Explore uses scoped structured search regardless of embedded shell support", () => {
  for (const embeddedSearchEnabled of [true, false]) {
    const text = buildExploreAgentPrompt({ embeddedSearchEnabled });
    assert.match(text, /Glob.*Grep|Grep.*Glob/s);
    assert.doesNotMatch(text, /Use `find` via Bash for broad/);
    assert.match(text, /remaining question/i);
  }
});

test("session guidance emits balanced Agent delegation rules only when Agent is available", () => {
  const withAgent = buildSessionGuidanceSection(
    ["Read", "Grep", "Glob", "Agent", "SendMessage", "Skill"],
    true,
  );
  assert.ok(withAgent);
  assert.match(withAgent.content, /# Session-specific guidance/u);
  assert.match(withAgent.content, /latest role team policy/u);
  assert.doesNotMatch(withAgent.content, /Proactively use|3 search\/read/u);
  assert.match(withAgent.content, /subagent_type: "Explore"/u);
  assert.match(withAgent.content, /Read, Grep, and Glob directly/u);
  assert.match(withAgent.content, /investigation/u);
  assert.match(withAgent.content, /via SendMessage/u);
  assert.match(withAgent.content, /invoke it via Skill/u);

  const withoutSendMessage = buildSessionGuidanceSection(["Read", "Agent"], false);
  assert.ok(withoutSendMessage);
  assert.match(withoutSendMessage.content, /use Read directly/u);
  assert.doesNotMatch(withoutSendMessage.content, /SendMessage/u);

  assert.equal(buildSessionGuidanceSection(["Read", "Grep", "Glob"], false), null);

  const skillOnly = buildSessionGuidanceSection(["Read", "Skill"], true);
  assert.ok(skillOnly);
  assert.doesNotMatch(skillOnly.content, /Agent tool/u);
  assert.match(skillOnly.content, /invoke it via Skill/u);
  assert.doesNotMatch(skillOnly.content, /\bLSP\b/u);

  const withLsp = buildSessionGuidanceSection(["Read", "LSP", "Grep", "Glob", "Agent"], false);
  assert.ok(withLsp);
  assert.match(withLsp.content, /Read, LSP, Grep, and Glob directly/u);
  assert.match(withLsp.content, /Use LSP instead of Grep for semantic symbol references/u);
  assert.match(withLsp.content, /impact.*workspaceDiagnostics/);
  assert.match(withLsp.content, /each batch item.*page.*source changes/u);
  assert.match(withLsp.content, /non-exhaustive.*Grep and Read/u);

  const focused = buildContextManagementSection().content;
  assert.match(focused, /LSP \(when available\) over Grep/u);
  assert.match(focused, /Read, Outline, LSP, Grep, Glob/u);
});

test("ContextBuilder injects Agent guidance for interactive sessions and suppresses it for workflow actors or disallowed Agent", () => {
  const baseConfig = {
    workingDirectory: "/fixture",
    envInfo: {
      cwd: "/fixture",
      platform: "linux",
      shell: "bash",
      osVersion: "fixture",
      nodeVersion: "24",
    },
  };
  const interactive = createContextBuilder({
    ...baseConfig,
    guidanceToolNames: ["Read", "Grep", "Glob", "Agent", "SendMessage"],
  }).build();
  assert.ok(interactive.sections.some((section) => section.source === "session_guidance"));

  const disallowed = createContextBuilder({
    ...baseConfig,
    guidanceToolNames: ["Read", "Grep", "Glob"],
  }).build();
  assert.ok(!disallowed.sections.some((section) => section.source === "session_guidance"));

  const workflowActor = createContextBuilder({
    ...baseConfig,
    guidanceToolNames: ["Read", "Agent"],
    workflowActor: {
      roleName: "worker",
      instructions: "Complete bounded task",
    },
  }).build();
  assert.ok(!workflowActor.sections.some((section) => section.source === "session_guidance"));

  const agentDescription = createAgentToolEntry().metadata.description ?? "";
  assert.match(agentDescription, /latest role team policy/u);
  assert.doesNotMatch(agentDescription, /3 search\/read/u);
  assert.match(agentDescription, /explicitly asks for a workflow/u);
  assert.match(agentDescription, /SendMessage/u);
  assert.match(createBuiltInExploreAgentProfile().description, /broad codebase exploration/iu);

  // 回归验证：SubagentContextBuilder 与 WorkflowActor 在实际暴露 LSP 时注入共享语义检索分工段，无 LSP 时零开销。
  const subagentWithLsp = createSubagentContextBuilder({
    agentPrompt: "Review code",
    envInfo: baseConfig.envInfo,
    guidanceToolNames: ["Read", "Outline", "LSP", "Grep"],
  })
    .build()
    .sections.map((section) => section.content)
    .join("\n");
  assert.match(subagentWithLsp, /Use LSP instead of Grep for semantic symbol references/u);

  const subagentWithoutLsp = createSubagentContextBuilder({
    agentPrompt: "Review code",
    envInfo: baseConfig.envInfo,
    guidanceToolNames: ["Read", "Outline", "Grep"],
  })
    .build()
    .sections.map((section) => section.content)
    .join("\n");
  assert.doesNotMatch(
    subagentWithoutLsp,
    /Use LSP instead of Grep for semantic symbol references/u,
  );

  const workflowWithLsp = createContextBuilder({
    ...baseConfig,
    guidanceToolNames: ["Read", "LSP", "Grep"],
    workflowActor: { name: "reviewer", persona: "Check types and callers" },
  }).build();
  assert.ok(!workflowWithLsp.sections.some((section) => section.source === "session_guidance"));
  assert.match(
    workflowWithLsp.sections.map((section) => section.content).join("\n"),
    /Use LSP instead of Grep for semantic symbol references/u,
  );
});
