import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import {
  analyzeWorkflowScript,
  createWorkflowProgram,
  buildAskSpecs,
  collectSites,
  lowerWorkflow,
  InMemoryJournalStore,
  synthesizeAskSchemas,
  validate,
  type JsonSchema,
  type PersonaSpec,
} from "@lcode/dynamic-workflow";
import { runWorkflowScript } from "./harness.js";

const raw = await readFile(
  new URL("../../../plugins/lemon-workflow-plugin/templates/arena.dwf.ts", import.meta.url),
  "utf8",
);
const scriptText = raw.slice(raw.indexOf("*/") + 2);
const analysis = analyzeWorkflowScript(scriptText);
assert.equal(analysis.ok, true, JSON.stringify(analysis.diagnostics));
const program = createWorkflowProgram(scriptText);
const sites = collectSites(program);
const synthesis = synthesizeAskSchemas(program, sites);
assert.deepEqual(synthesis.diagnostics, []);
const askSpecs = buildAskSpecs(sites, synthesis.schemas);
const lowered = lowerWorkflow(program, sites).code;
const goal = "Preserve cursor position";
const criteria = "No extra frame latency";
interface Options {
  count?: number;
  objective?: string;
  votes?: number[];
  duplicate?: boolean;
  noProof?: boolean;
  partial?: boolean;
  replay?: boolean;
}
interface Comparison {
  status: string;
  winner: number | null;
  assessments: { choice: number; candidate: number | null }[];
  proposals: { proposal: string }[];
}

async function compare(options: Options = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "workflow-arena-"));
  const journal = new InMemoryJournalStore();
  const actors: PersonaSpec[] = [];
  const prompts: string[] = [];
  const judgments: string[] = [];
  const published: string[] = [];
  const count = options.count ?? 2;
  let reads = 0;
  const execute = () =>
    runWorkflowScript({
      scriptText,
      lowered,
      cwd,
      runId: "arena",
      args: {
        goal: options.objective ?? goal,
        criteria,
        ...(options.count === undefined ? {} : { candidates: count }),
      },
      askSpecs,
      caps: { maxConcurrency: 2 },
      timeoutMs: 15000,
      validate: (schema, value) => validate(schema as JsonSchema, value),
      makeDriver: (sink) => ({
        journal,
        emit: () => {},
        createActorSession: async (_, persona) => {
          actors.push(persona);
          return { id: persona.name ?? "" };
        },
        startAsk: ({ id }, instance, message) => {
          prompts.push(message.instructions);
          if (id.startsWith("candidate-")) {
            const label = options.duplicate ? 1 : Number(id.slice("candidate-".length));
            sink.askSubmitAttempted(instance, {
              proposal: "Approach " + label,
              evidence: options.noProof ? [] : ["src/editor.ts:11"],
              assumptions: ["Visible cursor"],
              risks: ["Extra renders"],
              cost: "One module",
              checks: ["Move a cursor in a large document"],
            });
          } else {
            const reverse = id === "judge-reverse";
            judgments.push(message.instructions);
            sink.askSubmitAttempted(instance, {
              choice: options.votes?.[reverse ? 1 : 0] ?? (reverse ? count : 1),
              comparisons: Array.from(
                { length: options.partial ? 1 : count },
                (_, i) => "Reviewed option " + (i + 1),
              ),
              reason: "Fewer writes",
              check: "Measure cursor latency",
            });
          }
        },
        respondToSubmit: (_, verdict) => assert.equal(verdict.kind, "accept"),
        cancelAsk: () => {},
        executeWorldRead: async () => {
          reads++;
          throw new Error("Unexpected world read");
        },
        executeArtifactPublish: async (request) => {
          published.push(request.content ?? "");
          return { id: request.id, kind: request.op, version: request.version };
        },
      }),
    });
  try {
    const result = await execute();
    assert.equal(result.status, "completed", JSON.stringify(result));
    const before = actors.length;
    if (options.replay) {
      assert.deepEqual(await execute(), result);
      assert.equal(actors.length, before);
    }
    assert.equal(reads, 0);
    assert.ok(actors.every((persona) => persona.readOnly && persona.profile === "Explore"));
    assert.ok(prompts.every((prompt) => prompt.includes(goal) && prompt.includes(criteria)));
    return { comparison: result.artifact as Comparison, actors, judgments, published };
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test("arena compares named actors anonymously in two orders and never writes or relaunches on replay", async () => {
  const { comparison, actors, judgments, published } = await compare({ count: 3, replay: true });
  assert.equal(actors.length, 5);
  assert.equal(judgments.length, 2);
  for (const prompt of judgments) {
    assert.doesNotMatch(prompt, /candidate-\d|judge-|providerId|modelId/);
    assert.ok(prompt.includes("Approach 2"));
    assert.match(prompt, /reuse.*conflicts.*retest/iu);
  }
  assert.ok(
    judgments.some((prompt) => prompt.indexOf("Approach 1") < prompt.indexOf("Approach 3")),
  );
  assert.ok(
    judgments.some((prompt) => prompt.indexOf("Approach 1") > prompt.indexOf("Approach 3")),
  );
  assert.equal(comparison.status, "recommended");
  assert.equal(comparison.winner, 1);
  assert.deepEqual(
    comparison.assessments.map((item) => item.candidate),
    [1, 1],
  );
  assert.equal(published.length, 1);
  for (const text of [
    "Approach 1",
    "Approach 3",
    "Measure cursor latency",
    "Extra renders",
    "One module",
  ]) {
    assert.ok(published[0]?.includes(text), text);
  }
});

test("arena reports abstention, position bias, invalid selection and weak evidence as uncertain", async () => {
  for (const options of [
    { votes: [1, 1] },
    { votes: [0, 2] },
    { votes: [3, 1] },
    { partial: true },
    { noProof: true },
    { duplicate: true },
  ]) {
    const { comparison, published } = await compare(options);
    assert.equal(comparison.status, "uncertain");
    assert.equal(comparison.winner, null);
    assert.match(published[0]!, /uncertain/i);
  }
});

test("arena rejects invalid inputs before creating an actor and accepts four proposals", async () => {
  for (const options of [{ objective: " " }, { count: 1 }, { count: 3.5 }, { count: 5 }]) {
    const { comparison, actors } = await compare(options);
    assert.equal(comparison.status, "invalid");
    assert.equal(actors.length, 0);
  }
  const { comparison } = await compare({ count: 4, votes: [3, 2] });
  assert.equal(comparison.proposals.length, 4);
  assert.equal(comparison.winner, 3);
});
