import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CreateWorkflowInputSchema, type DynamicWorkflowRunSubmitRequest } from "@lcode/contracts";
import type { OrchestrationTask } from "@lcode/shared/lcode-protocol-v4";
import type { ToolExecutionContext, ToolInputResolutionContext } from "../types.js";
import { createWorkflowToolEntry as tool } from "./create-workflow.js";

const dir = fileURLToPath(
  new URL("../../../../../plugins/lemon-workflow-plugin/templates/", import.meta.url),
);
const selection = {
  providerId: "main",
  modelId: "model",
  options: { reasoningLevel: "high", speed: "fast" },
};
const actorSelection = { ...selection, providerId: "worker", options: { speed: "slow" } };
const id = "workflow-task";
const input = { orchestrationTaskId: id };
const catalog = {
  listModels: () =>
    ["main", "worker"].map((providerId) => ({
      providerId,
      modelId: "model",
      reasoningLevels: ["high"],
      speeds: ["slow", "fast"],
      current: false,
    })),
};

function context(workflow: OrchestrationTask["workflow"]): ToolInputResolutionContext {
  return {
    toolCallId: "tool",
    workingDirectory: process.cwd(),
    modelCatalogPort: catalog,
    workflowTemplateDirs: [{ pluginName: "lemon-workflow", dir }],
    orchestration: {
      claim(kind, taskId, toolCallId) {
        assert.deepEqual([kind, taskId, toolCallId], ["workflow", id, "tool"]);
        return { id, kind: "workflow", task: "Implement and review", workflow };
      },
    } as ToolInputResolutionContext["orchestration"],
  };
}

test("orchestration binds arena and scoped playbooks before approval", async () => {
  for (const [name, key, value] of [
    ["arena", "candidates", 2],
    ["plan-implement-verify", "workKind", "refactor"],
    ["deep-investigate", "focusMode", "why"],
  ] as const) {
    const resolved = await tool.resolveInput!(input, context({ name, args: { [key]: value } }));
    assert.ok(resolved.result, JSON.stringify(resolved));
    const parsed = CreateWorkflowInputSchema.parse(resolved.input);
    assert.equal(parsed.args?.[key], value);
    assert.equal(
      parsed.args?.[name === "deep-investigate" ? "question" : "goal"],
      "Implement and review",
    );
    assert.equal(tool.prepareApproval?.(parsed)?.gate, "ask");
  }
});
test("orchestrated template binds trusted source, options and fan-out actor before approval and submission", async () => {
  assert.equal(tool.validateInput?.(input).result, true);
  const ctx = context({
    name: "plan-implement-verify",
    args: { maxWorkers: 2 },
    selection,
    actors: [{ name: "worker", selection: actorSelection }],
  });
  const resolved = await tool.resolveInput!(
    { ...input, script: "return 0;", subagent_model: "wrong" },
    ctx,
  );
  assert.ok(resolved.result, JSON.stringify(resolved));
  const parsed = CreateWorkflowInputSchema.parse(resolved.input);
  assert.match(parsed.script!, /agent\("planner"/u);
  assert.equal(parsed.args?.goal, "Implement and review");
  assert.equal(parsed.args?.maxWorkers, 2);
  assert.equal(parsed.orchestrationTaskId, id);
  assert.deepEqual(parsed.subagent_selection, selection);
  assert.equal(parsed.subagent_model, "main/model$high");
  assert.equal(parsed.actor_model_overrides?.length, 1);
  assert.deepEqual(parsed.actor_model_overrides?.[0]?.selection, actorSelection);
  const gate = tool.prepareApproval?.(parsed);
  assert.ok(gate?.gate === "ask" && gate.display?.kind === "create_workflow");
  assert.ok(
    gate.display.causalityGraph?.lanes.some(
      (lane) => lane.id === parsed.actor_model_overrides?.[0]?.siteId,
    ),
  );
  const submissions: DynamicWorkflowRunSubmitRequest[] = [];
  const execution = {
    ...ctx,
    sessionId: "session",
    dynamicWorkflowRunPort: {
      submit: async (request: DynamicWorkflowRunSubmitRequest) => {
        submissions.push(request);
        return { runId: "run" };
      },
    },
  } as ToolExecutionContext;
  await assert.rejects(
    async () => tool.handler({ ...parsed, subagent_selection: actorSelection }, execution),
    /workflow selection/i,
  );
  await assert.rejects(
    async () => tool.handler(parsed, { ...execution, orchestration: undefined }),
    /orchestration/i,
  );
  const output = (await tool.handler(parsed, execution)) as { response: string };
  assert.match(output.response, /orchestration/i);
  assert.equal(submissions.length, 1);
  assert.deepEqual(submissions[0]?.actorModelOverrides, parsed.actor_model_overrides);
  assert.deepEqual(submissions[0]?.subagentModel, selection);
  assert.deepEqual(submissions[0]?.args, parsed.args);
});

test("saved project workflows bind declared arguments and actor names", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "workflow-orchestration-"));
  try {
    const templates = join(cwd, ".lcode", "workflows");
    await mkdir(templates, { recursive: true });
    await writeFile(
      join(templates, "inspect.dwf.ts"),
      [
        "/* lcode-workflow",
        "description: Inspect",
        "args:",
        "  target:",
        "    type: string",
        "    required: true",
        "*/",
        'const reviewer = agent("reviewer");',
        "return await reviewer.ask(String(args.target));",
      ].join("\n"),
    );
    const ctx = {
      ...context({
        name: "inspect",
        args: { target: "file" },
        actors: [{ name: "reviewer", selection }],
      }),
      workingDirectory: cwd,
    };
    const resolved = await tool.resolveInput!(input, ctx);
    assert.ok(resolved.result, JSON.stringify(resolved));
    const parsed = CreateWorkflowInputSchema.parse(resolved.input);
    assert.deepEqual(parsed.saved?.args, { target: "file" });
    assert.equal(parsed.saved?.scope, "project");
    assert.deepEqual(parsed.actor_model_overrides?.[0]?.selection, selection);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("unbound calls and unresolved or ambiguous actor assignments fail before approval", async () => {
  const script =
    'const a = agent("A"); const b = agent("A"); await a.ask("x"); return await b.ask("y");';
  assert.equal((await tool.resolveInput!({ ...input, script }, {})).result, false);
  assert.equal((await tool.resolveInput!(input, context({}))).result, false);
  for (const name of ["unknown", "A"]) {
    const resolved = await tool.resolveInput!(
      { ...input, script },
      context({ actors: [{ name, selection }] }),
    );
    assert.equal(resolved.result, false);
    if (!resolved.result) assert.match(resolved.message, /actor/iu);
  }
  const unsupported = { ...selection, options: { speed: "invalid" } };
  assert.equal(
    (await tool.resolveInput!({ ...input, script }, context({ selection: unsupported }))).result,
    false,
  );
  assert.equal(
    (await tool.resolveInput!(input, context({ name: "deep-investigate", args: { badKey: true } })))
      .result,
    false,
  );
});

test("ordinary workflow calls never accept forged runtime-only selections", async () => {
  const script = "return 1;";
  const resolved = await tool.resolveInput!(
    {
      script,
      subagent_selection: selection,
      actor_model_overrides: [{ siteId: "a", selection }],
    },
    {},
  );
  assert.ok(resolved.result);
  assert.deepEqual(resolved.input, { script });
});
