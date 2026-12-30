import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { before } from "node:test";
import { promisify } from "node:util";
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
  type EngineConfig,
  type PersonaSpec,
  type JsonSchema,
} from "../index.js";

const source = "src/parser.js";
const caller = "src/submit.js";
const finding = {
  file: source,
  line: 23,
  severity: "high",
  title: "Empty input is lost",
  evidence: "Parser drops empty input",
  suggestion: "Accept empty input",
};
const reproduction = {
  file: source,
  line: 23,
  testFile: "tests/parser.test.mjs",
  testName: "empty input",
  assertion: "expected empty result",
};
const confirmed = {
  verdict: "confirmed",
  reason: "Caller passes an empty string",
  causeLocation: "src/parser.js:23",
  rootCause: "falsy check",
  check: "Submit an empty string",
};
const boundary = {
  assumption: "All callers trim inputs",
  evidence: "src/submit.js:37 passes raw strings",
  check: "Submit whitespace through the form",
};
interface Options {
  files?: string[];
  args?: Record<string, unknown>;
  unreadable?: string;
  truncated?: string;
  untracked?: string;
  latest?: string[];
  findings?: (typeof finding)[];
  crossFile?: (typeof finding)[];
  decisions?: (typeof confirmed)[];
  execute?: (argv: string[]) => Promise<unknown>;
}
interface Result {
  baseline: string;
  reviewedFiles: number;
  coverage: {
    total: number;
    partial: boolean;
    omitted: number;
    nextStart: number | null;
    skipped: { file: string; reason: string }[];
    truncated: string[];
  };
  confirmedFindings: number;
  candidateFindings: number;
  groups: { ids: number[] }[];
  decisions: { finding: typeof finding; status: string; reason: string; origin: string }[];
  reproduction: { status: string; exitCode?: number | null };
}
let run: (host: WorkflowEngine) => Promise<Result>;
let askSpecs: EngineConfig["askSpecs"];
before(async () => {
  const raw = await readFile(
    new URL(
      "../../../../plugins/lemon-workflow-plugin/templates/review-diff.dwf.ts",
      import.meta.url,
    ),
    "utf8",
  );
  const program = createWorkflowProgram(raw.slice(raw.indexOf("*/") + 2));
  assert.deepEqual(collectDiagnostics(program.program), []);
  const sites = collectSites(program);
  const schemas = synthesizeAskSchemas(program, sites);
  assert.deepEqual(schemas.diagnostics, []);
  askSpecs = buildAskSpecs(sites, schemas.schemas);
  run = runInNewContext("(async (__host) => { " + lowerWorkflow(program, sites).code + " })");
});

async function review(options: Options = {}) {
  const actors: PersonaSpec[] = [];
  const prompts: string[] = [];
  const commands: string[][] = [];
  const snapshots: string[] = [];
  let markdown = "";
  const driver: WorkflowDriver = {
    journal: new InMemoryJournalStore(),
    emit: () => {},
    createActorSession: async (_, persona) => {
      actors.push(persona);
      return { id: persona.name! };
    },
    startAsk: ({ id }, instance, message) => {
      prompts.push(message.instructions);
      const value = id.startsWith("reviewer-")
        ? {
            findings: id === "reviewer-1" ? (options.findings ?? [finding]) : [],
            notes: "",
          }
        : id.startsWith("confirmer-")
          ? (options.decisions?.[Number(id.slice("confirmer-".length)) - 1] ?? confirmed)
          : { ...boundary, findings: options.crossFile ?? [] };
      queueMicrotask(() => {
        if (message.typed) engine.askSubmitAttempted(instance, value);
        engine.askTurnEnded(instance, "fixture");
      });
    },
    respondToSubmit: (_, verdict) => {
      if (verdict.kind !== "accept") engine.stop("user");
    },
    cancelAsk: () => {},
    executeWorldRead: async (op, args) => {
      if (op === "git-changed-files")
        return args[0] === "HEAD^" ? (options.latest ?? []) : (options.files ?? [source]);
      if (op === "git-log") return options.latest ? [{}, {}] : [{}];
      if (op === "git-status") return { untracked: options.untracked ? [options.untracked] : [] };
      if (op === "git-diff" || op === "read") {
        const path = String(op === "read" ? args[0] : args[1]);
        snapshots.push(op + ":" + path);
        if (path === options.unreadable) throw new Error("fixture unavailable");
        return path === options.truncated ? "+".repeat(12001) : "+ fixture";
      }
      if (op !== "run") throw new Error("Unexpected world read " + op);
      const argv = [String(args[0]), ...(args[1] as string[])];
      commands.push(argv);
      return options.execute?.(argv) ?? { exitCode: 0, stdout: "", stderr: "" };
    },
    executeArtifactPublish: async ({ id, version, op, content }) => {
      markdown = content ?? "";
      return { id, version, kind: op };
    },
  };
  const engine = new WorkflowEngine({
    runId: "review",
    driver,
    caps: { maxConcurrency: 2 },
    askSpecs,
    validate: (schema, value) => validate(schema as JsonSchema, value),
    args: options.args ?? {},
  });
  try {
    const value = await run(Object.assign(engine, { args: options.args ?? {} }));
    engine.complete(value);
    const result = JSON.parse(JSON.stringify(value)) as Result;
    assert.ok(actors.every((a) => a.readOnly));
    return { result, commands, markdown, actors, snapshots, prompts };
  } finally {
    engine.stop("user");
    await engine.settled;
  }
}

test("review lists actual coverage, unavailable and truncated files and the next window", async () => {
  const files = [source, caller, ...Array.from({ length: 11 }, (_, i) => "src/" + i + ".js")];
  const { result, markdown, snapshots } = await review({
    files,
    truncated: source,
    unreadable: caller,
    untracked: files[2],
  });
  assert.equal(result.reviewedFiles, 11);
  assert.equal(result.coverage.total, 13);
  assert.equal(result.coverage.partial, true);
  assert.equal(result.coverage.omitted, 1);
  assert.equal(result.coverage.nextStart, 12);
  assert.deepEqual(result.coverage.truncated, [source]);
  assert.equal(result.coverage.skipped[0]?.file, caller);
  assert.ok(snapshots.includes("read:src/0.js"));
  for (const path of [source, caller, files[12]!]) assert.ok(markdown.includes(path));
  assert.match(markdown, /truncated/i);
  const next = await review({ files, args: { startAt: 12 }, findings: [] });
  assert.equal(next.result.reviewedFiles, 1);
  assert.equal(next.result.coverage.nextStart, null);
  assert.deepEqual(next.snapshots, ["git-diff:src/10.js"]);
});

test("review distinguishes no baseline, explicit base and clean workspace fallback", async () => {
  const empty = await review({ files: [] });
  assert.equal(empty.actors.length, 0);
  assert.equal(empty.result.reviewedFiles, 0);
  const explicit = await review({ files: [], latest: [source], args: { baseRef: "main" } });
  assert.equal(explicit.actors.length, 0);
  assert.equal(explicit.result.baseline, "main");
  const latest = await review({ files: [], latest: [source] });
  assert.equal(latest.result.baseline, "HEAD^");
  assert.equal(latest.result.reviewedFiles, 1);
});

test("independent review preserves original evidence, cross-file root causes and dissent", async () => {
  const denied = { ...finding, line: 41, evidence: "Rejected candidate" };
  const pending = { ...finding, line: 42, evidence: "Model claims this was reproduced" };
  const { result, commands, markdown } = await review({
    files: [source, caller],
    findings: [finding, denied, pending],
    crossFile: [{ ...finding, file: caller, line: 37, evidence: "Same cause at caller" }],
    decisions: [
      confirmed,
      { ...confirmed, verdict: "rejected", reason: "Dead code" },
      { ...confirmed, verdict: "pending", reason: "Missing fixture" },
      confirmed,
    ],
  });
  assert.equal(result.candidateFindings, 4);
  assert.equal(result.confirmedFindings, 2);
  assert.deepEqual(
    result.groups.map((group) => group.ids),
    [[1, 4]],
  );
  assert.deepEqual(
    result.decisions.map((item) => item.status),
    ["static", "rejected", "pending", "static"],
  );
  assert.deepEqual(result.decisions[0]?.finding, finding);
  assert.equal(result.decisions[3]?.origin, "cross-file");
  for (const text of [
    boundary.assumption,
    boundary.check,
    denied.evidence,
    "Dead code",
    "Missing fixture",
    pending.evidence,
  ]) {
    assert.ok(markdown.includes(text), text);
  }
  assert.deepEqual(commands, []);
});

test("only an explicit, unambiguous candidate can launch the fixed single test", async () => {
  for (const field of [
    { testFile: "../tests/parser.test.mjs" },
    { testFile: "/tests/a.test.js" },
    { testFile: "--eval" },
    { testName: ".*" },
    { assertion: "" },
    { line: 55 },
    { command: "node" },
  ]) {
    const check = await review({ args: { reproduction: { ...reproduction, ...field } } });
    assert.equal(check.commands.length, 0);
    assert.equal(check.result.decisions[0]?.status, "static");
  }
  for (const options of [
    { findings: [finding, finding] },
    { decisions: [{ ...confirmed, verdict: "rejected" }] },
    { findings: [{ ...finding, evidence: "" }] },
    { decisions: [{ ...confirmed, reason: "" }] },
  ]) {
    const check = await review({ ...options, args: { reproduction } });
    assert.equal(check.commands.length, 0);
  }
});

test("only a matching Node test assertion proves reproduction, never a command failure alone", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "lcode-review-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, "tests"));
  await writeFile(
    join(cwd, reproduction.testFile),
    [
      'import test from "node:test"; import assert from "node:assert/strict";',
      'test("empty input", () => assert.equal(1, 2, "expected empty result"));',
      'test("other test", () => assert.fail("wrong case"));',
    ].join("\n"),
  );
  let tap = "";
  const { result, commands, markdown } = await review({
    args: { reproduction },
    execute: async (argv) => {
      assert.deepEqual(argv, [
        "node",
        "--test",
        "--test-reporter=tap",
        "--test-name-pattern=^empty input$",
        reproduction.testFile,
      ]);
      try {
        const env = { ...process.env };
        delete env.NODE_TEST_CONTEXT;
        await promisify(execFile)(process.execPath, argv.slice(1), { cwd, env });
        assert.fail("Expected the fixture assertion to fail");
      } catch (error) {
        const failure = error as { code: number; stdout: string; stderr: string };
        assert.equal(failure.code, 1);
        tap = failure.stdout;
        return { exitCode: failure.code, exitCodeKnown: true, stdout: tap, stderr: failure.stderr };
      }
    },
  });
  assert.equal(commands.length, 1);
  assert.equal(result.decisions[0]?.status, "reproduced", tap);
  assert.ok(markdown.includes(reproduction.assertion));
  for (const outcome of [
    { exitCode: 0 },
    { exitCode: 1, exitCodeKnown: false },
    { exitCode: 1, exitCodeKnown: undefined },
    { exitCode: 2 },
    { exitCode: 1, stdout: "compile failed" },
    { exitCode: 1, stdout: tap.replace("expected empty result", "other failure") },
    { exitCode: 1, stdout: tap.replace("ERR_ASSERTION", "ERR_MODULE_NOT_FOUND") },
    { exitCode: 1, stdout: tap.replace("parser.test.mjs", "other.test.mjs") },
    { exitCode: 1, stdout: tap.replace("not ok 1 - empty input", "not ok 1 - other") },
    { exitCode: 1, stdout: tap.replace("# tests 1", "# tests 2") },
  ]) {
    const mismatch = await review({
      args: { reproduction },
      execute: async () => ({ exitCodeKnown: true, stdout: tap, stderr: "", ...outcome }),
    });
    assert.equal(mismatch.result.decisions[0]?.status, "static");
    assert.notEqual(mismatch.result.reproduction.status, "reproduced");
  }
});
