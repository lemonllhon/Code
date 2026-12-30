import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import {
  buildAskSpecs,
  collectDiagnostics,
  collectSites,
  createWorkflowProgram,
  lowerWorkflow,
  synthesizeAskSchemas,
  validate,
  InMemoryJournalStore,
  WorkflowEngine,
  type WorkflowDriver,
  type JsonSchema,
} from "../index.js";

test("read-only investigation separates current mechanics, decision history and disproof", async () => {
  const raw = await readFile(
    new URL(
      "../../../../plugins/lemon-workflow-plugin/templates/deep-investigate.dwf.ts",
      import.meta.url,
    ),
    "utf8",
  );
  const program = createWorkflowProgram(raw.slice(raw.indexOf("*/") + 2));
  assert.deepEqual(collectDiagnostics(program.program), []);
  const sites = collectSites(program);
  const schemas = synthesizeAskSchemas(program, sites);
  assert.deepEqual(schemas.diagnostics, []);
  const execute = runInNewContext("(async (__host)=>{" + lowerWorkflow(program, sites).code + "})");
  for (const [focusMode, pattern] of [
    ["how", /call chain/i],
    ["why", /decision record/i],
    ["cause", /disprove/i],
  ] as const) {
    const prompts: string[] = [];
    const args = {
      question: "Why was the state changed?",
      focusMode,
      angles: ["a", "a", "b", "c", "d", "e", "f", "g"],
    };
    const driver: WorkflowDriver = {
      journal: new InMemoryJournalStore(),
      emit: () => {},
      createActorSession: async (_, persona) => {
        assert.ok(persona.readOnly);
        return { id: persona.name! };
      },
      startAsk: ({ id }, instance, message) => {
        prompts.push(message.instructions);
        queueMicrotask(() => {
          if (message.typed)
            engine.askSubmitAttempted(instance, {
              angle: id,
              confirmedFacts: ["claim-" + id],
              hypotheses: [],
              citations: id === "investigator-1" ? [] : ["src/test.ts:20"],
              openQuestions: [],
            });
          engine.askTurnEnded(instance, "brief");
        });
      },
      respondToSubmit: (_, v) => {
        if (v.kind !== "accept") engine.stop("user");
      },
      cancelAsk: () => {},
      executeWorldRead: async () => {
        throw new Error("must not run commands");
      },
      executeArtifactPublish: async ({ id, version, op }) => ({ id, version, kind: op }),
    };
    const engine = new WorkflowEngine({
      runId: "inspect",
      driver,
      caps: { maxConcurrency: 2 },
      askSpecs: buildAskSpecs(sites, schemas.schemas),
      validate: (schema, value) => validate(schema as JsonSchema, value),
      args,
    });
    try {
      const value = await execute(Object.assign(engine, { args }));
      engine.complete(value);
      assert.equal(value.focusMode, focusMode);
      assert.equal(value.anglesInvestigated, 6);
      assert.deepEqual([...value.omittedAngles], ["g"]);
      assert.equal(value.reports[0].confirmedFacts.length, 0);
      assert.ok(value.reports[0].hypotheses.includes("claim-investigator-1"));
      assert.equal(prompts.length, 7);
      for (const prompt of prompts) assert.match(prompt, pattern);
    } finally {
      engine.stop("user");
    }
  }
});
