import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  analyzeWorkflowScript,
  buildAskSpecs,
  collectSites,
  createWorkflowProgram,
  InMemoryJournalStore,
  lowerWorkflow,
  synthesizeAskSchemas,
  validate,
  WorkflowError,
  type JsonSchema,
} from "@lcode/dynamic-workflow";
import { runWorkflowScript } from "./harness.js";

const template = new URL(
  "../../../plugins/lemon-workflow-plugin/templates/plan-implement-verify.dwf.ts",
  import.meta.url,
);
const source = await readFile(template, "utf8");
const scriptText = source.slice(source.indexOf("*/") + 2);
const analysis = analyzeWorkflowScript(scriptText);
assert.equal(analysis.ok, true, JSON.stringify(analysis.diagnostics));
const program = createWorkflowProgram(scriptText);
const sites = collectSites(program);
const { schemas, diagnostics } = synthesizeAskSchemas(program, sites);
assert.deepEqual(diagnostics, []);
const askSpecs = buildAskSpecs(sites, schemas);
const lowered = lowerWorkflow(program, sites).code;

function slice(id: string, ...writablePaths: string[]) {
  return { id, title: id, instructions: "Update the requested area", writablePaths };
}

interface Scenario {
  workKind?: string;
  slices?: ReturnType<typeof slice>[];
  verifyPreset?: string;
  exitCode?: number;
  exitCodeKnown?: boolean | null;
  rejected?: boolean;
  approved?: boolean;
  issues?: string[];
  blockers?: string[];
  responseId?: string;
  failWorker?: string;
  changedFiles?: string[];
  replay?: boolean;
}

interface Delivery {
  status: string;
  passed: boolean;
  summary: string;
  verification: { status: string; exitCode: number | null };
  coverage: { planned: string[]; completed: string[]; missing: string[] };
  review: { passed: boolean } | null;
  blockers: string[];
  issues: string[];
  outcomes: { id: string }[];
}

async function run(input: Scenario) {
  const cwd = await mkdtemp(join(tmpdir(), "workflow-delivery-"));
  const journal = new InMemoryJournalStore();
  const slices = input.slices ?? [slice("one", "src")];
  const commands: unknown[][] = [];
  const asked: string[] = [];
  const instructions: string[] = [];
  const published: string[] = [];
  const execute = () =>
    runWorkflowScript({
      scriptText,
      lowered,
      cwd,
      runId: "delivery-verdict",
      args: {
        goal: "Implement a feature",
        maxWorkers: 2,
        verifyPreset: input.verifyPreset,
        workKind: input.workKind,
      },
      askSpecs,
      caps: { maxConcurrency: 2 },
      validate: (schema, value) => validate(schema as JsonSchema, value),
      timeoutMs: 15_000,
      makeDriver: (sink) => ({
        journal,
        emit: () => {},
        createActorSession: async (_, persona) => ({ id: persona.name ?? "" }),
        startAsk: ({ id }, instance, message) => {
          instructions.push(message.instructions);
          asked.push(id);
          if (id === "planner") {
            sink.askSubmitAttempted(instance, { overview: "Plan", slices });
          } else if (id === "final-reviewer") {
            sink.askSubmitAttempted(instance, {
              passed: input.approved ?? true,
              summary: "Reviewer opinion",
              issues: input.issues ?? [],
            });
          } else {
            const work = slices[Number(id.split("-")[1]) - 1]!;
            if (input.failWorker === work.id) {
              sink.askFailed(instance, new WorkflowError("DriverError", "No receipt"));
              return;
            }
            sink.askSubmitAttempted(instance, {
              id: input.responseId ?? work.id,
              changedFiles: input.changedFiles ?? [work.writablePaths[0] + "/file.ts"],
              summary: "Implemented",
              checksRun: ["self-reported success"],
              blockers: input.blockers ?? [],
            });
          }
        },
        respondToSubmit: (_, verdict) => assert.equal(verdict.kind, "accept"),
        cancelAsk: () => {},
        executeWorldRead: async (op, args) => {
          assert.equal(op, "run");
          commands.push(args);
          if (input.rejected) throw new Error("fixture command rejected");
          return {
            exitCode: input.exitCode ?? 0,
            ...(input.exitCodeKnown === null ? {} : { exitCodeKnown: input.exitCodeKnown ?? true }),
            stdout: "ok",
            stderr: "",
          };
        },
        executeArtifactPublish: async (request) => {
          published.push(request.content ?? "");
          return { id: request.id, kind: request.op, version: request.version };
        },
      }),
    });
  try {
    const settlement = await execute();
    assert.equal(settlement.status, "completed", JSON.stringify(settlement));
    if (input.replay) {
      const original = [...asked];
      assert.deepEqual(await execute(), settlement);
      assert.deepEqual(asked, original);
    }
    assert.equal(published.length, 1);
    const delivery = settlement.artifact as Delivery;
    return { delivery, asked, instructions, commands, markdown: published[0]! };
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

test("planner, worker and reviewer receive the same selected playbook without extra actors or checks", async () => {
  for (const [workKind, pattern] of [
    ["bug", /reproduce.*two attempts/i],
    ["refactor", /characterization checks/i],
    ["feature", /user-visible outcome.*negative case/i],
  ] as const) {
    const { instructions, commands, delivery } = await run({ workKind });
    assert.equal(instructions.length, 3);
    for (const instruction of instructions) assert.match(instruction, pattern);
    assert.equal(commands.length, 0);
    assert.equal(delivery.status, "unverified");
  }
});
for (const [title, input, expected, verification] of [
  ["no check", {}, "unverified", "not-run"],
  ["unsupported preset", { verifyPreset: "custom" }, "unverified", "not-run"],
  ["nonzero exit despite approval", { verifyPreset: "pnpm-test", exitCode: 1 }, "failed", "failed"],
  [
    "missing real exit",
    { verifyPreset: "pnpm-test", exitCodeKnown: false },
    "unverified",
    "unknown",
  ],
  [
    "old journal value",
    { verifyPreset: "pnpm-test", exitCodeKnown: null },
    "unverified",
    "unknown",
  ],
  [
    "old nonzero",
    { verifyPreset: "pnpm-test", exitCodeKnown: null, exitCode: 2 },
    "failed",
    "failed",
  ],
  ["driver error", { verifyPreset: "pnpm-test", rejected: true }, "unverified", "unknown"],
  ["review rejected", { verifyPreset: "pnpm-typecheck", approved: false }, "failed", "passed"],
  [
    "review contradicts itself",
    { verifyPreset: "pnpm-test", issues: ["defect"] },
    "failed",
    "passed",
  ],
  ["worker blocked", { verifyPreset: "pnpm-test", blockers: ["missing API"] }, "failed", "passed"],
  ["wrong response", { verifyPreset: "pnpm-test", responseId: "other" }, "failed", "passed"],
  ["out of scope", { verifyPreset: "pnpm-test", changedFiles: ["src2/a"] }, "failed", "passed"],
  [
    "duplicate file",
    { verifyPreset: "pnpm-test", changedFiles: ["src/a", "src/./a"] },
    "failed",
    "passed",
  ],
  ["all gates and replay", { verifyPreset: "npm-test", replay: true }, "passed", "passed"],
] satisfies [string, Scenario, string, string][]) {
  test("delivery template: " + title, async () => {
    const { delivery, markdown, commands } = await run(input);
    assert.equal(delivery.passed, expected === "passed");
    assert.equal(delivery.status, expected);
    assert.equal(delivery.verification.status, verification);
    assert.equal(delivery.review?.passed, input.approved ?? true);
    assert.equal(commands.length, verification === "not-run" ? 0 : 1);
    if (verification === "unknown") assert.equal(delivery.verification.exitCode, null);
    if (input.exitCode !== undefined) assert.equal(delivery.verification.exitCode, input.exitCode);
    if (input.responseId) assert.deepEqual(delivery.coverage.missing, ["one"]);
    if (input.blockers) assert.match(delivery.blockers.join(" "), /missing API/);
    if (input.issues) assert.match(delivery.issues.join(" "), /defect/);
    if (input.replay) assert.deepEqual(commands, [["npm", ["test"]]]);
    assert.ok(markdown.includes(delivery.summary));
    assert.ok(markdown.includes(expected.toUpperCase()));
    assert.ok(markdown.includes("Reviewer opinion"));
  });
}

for (const [title, slices] of [
  ["empty plan", []],
  ["worker limit", [slice("a", "a"), slice("b", "b"), slice("lost", "c")]],
  ["ambiguous ID", [slice("a", "a"), slice(" a ", "b")]],
  ["empty scope", [slice("a")]],
  ["blank path", [slice("a", " ")]],
  ["workspace root", [slice("a", "./")]],
  ["directory escape", [slice("a", "src/../sibling")]],
  ["absolute path", [slice("a", "C:\\work")]],
  ["duplicate path", [slice("a", "src/a", "src\\a")]],
  ["ancestor", [slice("a", "src\\a/b"), slice("b", "./SRC/a/")]],
] satisfies [string, ReturnType<typeof slice>[]][]) {
  test("invalid plan prevents all side effects: " + title, async () => {
    const { delivery, asked, commands, markdown } = await run({ slices, verifyPreset: "npm-test" });
    assert.deepEqual(asked, ["planner"]);
    assert.deepEqual(commands, []);
    assert.equal(delivery.passed, false);
    assert.equal(delivery.status, "failed");
    assert.equal(delivery.review, null);
    assert.ok(delivery.issues.length > 0);
    assert.deepEqual(delivery.coverage.missing, delivery.coverage.planned);
    assert.equal(delivery.coverage.planned.length, slices.length);
    if (slices.length === 3) assert.match(markdown, /lost/);
  });
}

test("separate path segments can run concurrently and every slice remains visible", async () => {
  const { delivery, commands } = await run({
    slices: [slice("a", "src/lib"), slice("b", "src/library")],
    verifyPreset: "pnpm-typecheck",
  });
  assert.deepEqual(delivery.coverage.completed, ["a", "b"]);
  assert.deepEqual(delivery.coverage.missing, []);
  assert.deepEqual(commands, [["pnpm", ["typecheck"]]]);
  assert.equal(delivery.passed, true);
});

test("missing worker receipt preserves the other completed result and stops downstream work", async () => {
  const { delivery, commands, asked, markdown } = await run({
    slices: [slice("a", "src/lib"), slice("b", "src/library")],
    failWorker: "a",
    verifyPreset: "pnpm-typecheck",
  });
  assert.equal(delivery.passed, false);
  assert.deepEqual(delivery.coverage.completed, ["b"]);
  assert.deepEqual(delivery.coverage.missing, ["a"]);
  assert.deepEqual(
    delivery.outcomes.map((item) => item.id),
    ["b"],
  );
  assert.deepEqual(commands, []);
  assert.equal(asked.includes("final-reviewer"), false);
  assert.match(markdown, /a — missing receipt/);
  assert.match(markdown, /b — Implemented/);
});
