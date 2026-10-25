import assert from "node:assert/strict";
import test from "node:test";
import { FACADE_DTS, SNIPPET_FACADE_DTS } from "@lcode/dynamic-workflow";
import { AMEND_WORKFLOW_TOOL_DESCRIPTION } from "./amend-workflow-description.js";
import { CREATE_WORKFLOW_TOOL_DESCRIPTION } from "./create-workflow-description.js";
import { EVAL_WORKFLOW_SNIPPET_TOOL_DESCRIPTION } from "./eval-workflow-snippet-description.js";
import { SAVE_WORKFLOW_TOOL_DESCRIPTION } from "./save-workflow-description.js";
import { compactWorkflowFacadeForDescription } from "./workflow-description-facade.js";
import { createToolRegistry } from "../registry.js";
import { registerBuiltInTools } from "./index.js";

test("prompt facade keeps declarations while dropping compiler documentation", () => {
  const compact = compactWorkflowFacadeForDescription(FACADE_DTS);

  assert.match(compact, /declare function agent/u);
  assert.match(compact, /declare const world/u);
  assert.match(compact, /declare const artifact/u);
  assert.doesNotMatch(compact, /\/\*\*/u);
  assert.ok(compact.length < FACADE_DTS.length / 2);
  assert.ok(
    compactWorkflowFacadeForDescription(SNIPPET_FACADE_DTS).length < SNIPPET_FACADE_DTS.length / 2,
  );
});

test("authoring names one deliverable, a stop condition and real dependency boundaries", () => {
  assert.match(CREATE_WORKFLOW_TOOL_DESCRIPTION, /one deliverable/u);
  assert.match(CREATE_WORKFLOW_TOOL_DESCRIPTION, /scope.*stop condition/u);
  assert.match(CREATE_WORKFLOW_TOOL_DESCRIPTION, /independent.*investigations.*before awaiting/u);
  assert.match(CREATE_WORKFLOW_TOOL_DESCRIPTION, /same.actor.*FIFO/u);
  assert.match(CREATE_WORKFLOW_TOOL_DESCRIPTION, /single writer/u);
});

test("workflow tool descriptions stay within their prompt budgets", () => {
  assert.ok(CREATE_WORKFLOW_TOOL_DESCRIPTION.length <= 6_500);
  assert.ok(AMEND_WORKFLOW_TOOL_DESCRIPTION.length <= 3_000);
  assert.ok(SAVE_WORKFLOW_TOOL_DESCRIPTION.length <= 4_500);
  assert.ok(EVAL_WORKFLOW_SNIPPET_TOOL_DESCRIPTION.length <= 2_500);
});

test("every authoring entry keeps the entire current compiler facade without loading a plugin", () => {
  const full = compactWorkflowFacadeForDescription(FACADE_DTS);
  const snippet = compactWorkflowFacadeForDescription(SNIPPET_FACADE_DTS);
  assert.ok(CREATE_WORKFLOW_TOOL_DESCRIPTION.includes(full));
  assert.ok(SAVE_WORKFLOW_TOOL_DESCRIPTION.includes(full));
  assert.ok(EVAL_WORKFLOW_SNIPPET_TOOL_DESCRIPTION.includes(snippet));
  for (const rule of [
    "explicit",
    "script",
    "path",
    "saved",
    "AmendWorkflow",
    "max_concurrency",
    "subagent_model",
    "phase(",
    "world.run",
    "diagnostics",
  ]) {
    assert.ok(CREATE_WORKFLOW_TOOL_DESCRIPTION.includes(rule), rule);
  }
  assert.match(SAVE_WORKFLOW_TOOL_DESCRIPTION, /user.*(asks|agrees)/i);
});

test("snippet authoring is optional and keeps command-specific direct submission", () => {
  assert.match(EVAL_WORKFLOW_SNIPPET_TOOL_DESCRIPTION, /Optional authoring test bench/);
  assert.match(EVAL_WORKFLOW_SNIPPET_TOOL_DESCRIPTION, /\/lemon.*CreateWorkflow/);
  assert.match(EVAL_WORKFLOW_SNIPPET_TOOL_DESCRIPTION, /REMOVE.*path/);
  assert.match(EVAL_WORKFLOW_SNIPPET_TOOL_DESCRIPTION, /preserve.*snippet.*timeout/i);
  assert.match(EVAL_WORKFLOW_SNIPPET_TOOL_DESCRIPTION, /signature.*requires.*both/i);
});

test("the full fixed tool set has a bounded stable prompt without changing registration or schemas", () => {
  const project = () => {
    const registry = createToolRegistry();
    registerBuiltInTools(registry, {
      includeAgent: true,
      includeSendMessage: true,
      includeSkill: true,
      includeDynamicWorkflow: true,
    });
    return registry
      .toContracts()
      .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  };
  const tools = project();
  assert.equal(tools.length, 35);
  assert.ok(tools.reduce((total, tool) => total + tool.description.length, 0) <= 45_000);
  assert.ok(JSON.stringify(tools).length <= 80_000);
  assert.deepEqual(
    project(),
    tools,
    "fresh registration remains deterministic; no live execution closures are cached",
  );
});
