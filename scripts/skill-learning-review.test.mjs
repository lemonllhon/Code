import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { createNodeCustomCommandAdapter } from "../apps/lcode-cli/packages/adapters/src/commands/index.ts";
import { expandCustomCommandPrompt } from "../apps/lcode-cli/packages/contracts/src/commands/index.ts";
import { resolveLCodeBuiltinPromptCommand } from "../apps/lcode-cli/packages/bootstrap/src/builtin-prompt-command.ts";
import { isReservedLCodeSlashCommandName } from "../apps/lcode-cli/packages/bootstrap/src/slash-command-surface.ts";

const plugins = resolve("apps/lcode-cli/plugins");
const compare = join(
  plugins,
  "skill-creator-plugin/skills/skill-creator/scripts/compare-evals.mjs",
);
const commandRoot = join(plugins, "lemon-workflow-plugin/commands");

test("prevention and reusable recipes are confined to read-only learn review", () => {
  const scope = "复盘测试漏跑\n只看当前项目";
  const review = resolveLCodeBuiltinPromptCommand("/learn --review " + scope);
  assert.ok(review.endsWith("Review scope:\n" + scope));
  assert.match(review, /read-only/);
  assert.match(review, /independent.*corrections/i);
  assert.match(review, /withdrawn/i);
  assert.match(review, /regression test/i);
  assert.match(review, /historical failure/i);
  assert.match(review, /existing skill/i);
  assert.doesNotMatch(review, /expectedRevision/);
  assert.doesNotMatch(
    resolveLCodeBuiltinPromptCommand("/learn 个人规则改为中文"),
    /historical failure/i,
  );
  const joint = "/learn --memory 测试漏跑";
  assert.equal(resolveLCodeBuiltinPromptCommand(joint), joint);
});

test("the plugin discovers and expands scoped read-only commands without prerequisite skills", async () => {
  const request = {
    workingDirectory: plugins,
    roots: [{ path: commandRoot, source: "plugin", scope: "user", priority: 1 }],
  };
  const adapter = createNodeCustomCommandAdapter();
  for (const name of ["recall", "catchup"]) {
    assert.equal(isReservedLCodeSlashCommandName(name), false);
    const command = await adapter.loadCommand({ ...request, name });
    assert.deepEqual(command.metadata.skills, []);
    assert.equal(command.metadata.model, undefined);
    for (const args of ["", "对话恢复\n工作区重连"]) {
      const { prompt } = expandCustomCommandPrompt({ args, command });
      if (args) assert.ok(prompt.includes(args));
      assert.doesNotMatch(prompt, /\$ARGUMENTS/);
      assert.match(prompt, /只读/);
      if (name === "recall") {
        assert.match(prompt, /SessionHistorySearch/);
        assert.match(prompt, /ReadSessionContext/);
        assert.match(prompt, /截断/);
        assert.match(prompt, /persistCapsule/);
      } else {
        assert.match(prompt, /GetWorkflowRun/);
        assert.match(prompt, /交接/);
        assert.match(prompt, /工作树.*版本.*排队.*合并/u);
        assert.match(prompt, /去重/);
      }
    }
    const disabled = createNodeCustomCommandAdapter({ disabledPaths: [command.metadata.path] });
    await assert.rejects(disabled.loadCommand({ ...request, name }), /not found/iu);
  }
});

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "lcode-blind-trials-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, "evals.json");
  const ballot = join(dir, "votes.json");
  const ok = (output) => ({ triggered: true, passed: true, output });
  const skip = { triggered: false, passed: true, output: "translation" };
  const cases = [
    {
      id: "task",
      prompt: "检查提交",
      shouldTrigger: true,
      expected: "指出遗漏",
      baseline: ok("old"),
      candidate: ok("new"),
      withoutRule: ok("less"),
    },
    {
      id: "near",
      prompt: "解释审查术语",
      shouldTrigger: false,
      expected: "只做解释",
      baseline: skip,
      candidate: ok("false positive"),
      withoutRule: skip,
    },
    {
      id: "other",
      prompt: "翻译短语",
      shouldTrigger: false,
      expected: "正常翻译",
      baseline: skip,
      candidate: skip,
      withoutRule: skip,
    },
    {
      id: "failure",
      prompt: "检查文件",
      shouldTrigger: true,
      expected: "查证内容",
      baseline: ok("pass"),
      candidate: { ...ok("miss"), passed: false },
    },
  ];
  const data = { skillName: "project-review", rule: "require a reproduction", cases };
  return {
    data,
    async run(votes) {
      const snapshot = JSON.stringify(data);
      await writeFile(input, snapshot);
      if (votes !== undefined) await writeFile(ballot, JSON.stringify(votes));
      const args = votes === undefined ? ["prepare", input] : ["score", input, ballot];
      const { stdout } = await promisify(execFile)(process.execPath, [compare, ...args], {
        cwd: dir,
        windowsHide: true,
      });
      assert.equal(await readFile(input, "utf8"), snapshot);
      return JSON.parse(stdout);
    },
  };
}

test("offline trial comparison anonymizes both orders, keeps failures and tests one rule", async (t) => {
  const { run } = await fixture(t);
  const ready = await run();
  assert.equal(ready.modelEvaluated, false);
  assert.deepEqual(
    ready.rounds.map((round) => round.length),
    [2, 2],
  );
  assert.doesNotMatch(
    JSON.stringify(ready.rounds),
    /baseline|candidate|withoutRule|project-review|require a reproduction/,
  );
  for (const pair of ready.rounds[0]) {
    assert.ok(
      ready.rounds[1].some(
        (reverse) => pair.a === reverse.b && pair.b === reverse.a && pair.id !== reverse.id,
      ),
    );
  }
  const votes = ready.rounds.flat().map(({ id, a }) => ({ id, choice: a === "new" ? "a" : "b" }));
  const scored = await run(votes);
  assert.equal(scored.modelEvaluated, false);
  assert.deepEqual(
    scored.cases.map((c) => [c.id, c.vsBaseline, c.vsWithoutRule]),
    [
      ["task", "candidate", "candidate"],
      ["near", "baseline", "withoutRule"],
      ["other", "tie", "tie"],
      ["failure", "baseline", "incomplete"],
    ],
  );
  assert.deepEqual(scored.cases[1].failed, ["candidate"]);
  assert.deepEqual(scored.cases[3].failed, ["candidate"]);
  assert.equal(
    (await run(votes.map((v) => ({ ...v, choice: "a" })))).cases[0].vsBaseline,
    "inconclusive",
  );
  assert.equal((await run([])).cases[0].vsBaseline, "inconclusive");
});

test("refuse one-sided trials, malformed observations and duplicate or stale decisions", async (t) => {
  const { data, run } = await fixture(t);
  const pair = (await run()).rounds[0][0];
  const vote = { id: pair.id, choice: "a" };
  await assert.rejects(run([vote, vote]), /duplicate/i);
  data.cases[0].candidate.output = "changed";
  await assert.rejects(run([vote]), /unknown/i);
  data.cases[0].candidate.passed = "true";
  await assert.rejects(run(), /passed/i);
  data.cases[0].candidate.passed = true;
  data.cases = data.cases.slice(0, 1);
  await assert.rejects(run(), /positive and negative/i);
});

test("plain comparisons do not require ablation and incomplete runs never win", async (t) => {
  const { data, run } = await fixture(t);
  delete data.rule;
  await assert.rejects(run(), /single removed rule/i);
  for (const item of data.cases) delete item.withoutRule;
  const [task, near, other, failure] = data.cases;
  delete other.candidate;
  failure.baseline.passed = false;
  near.baseline = { ...near.baseline, triggered: true };
  const ready = await run();
  const votes = ready.rounds.flat().map((pair) => ({ id: pair.id, choice: "tie" }));
  const scored = await run(votes);
  assert.ok(scored.cases.every((item) => !("vsWithoutRule" in item)));
  assert.deepEqual(
    scored.cases.map((item) => item.vsBaseline),
    ["tie", "both-failed", "incomplete", "both-failed"],
  );
  task.baseline.passed = false;
  assert.equal((await run([])).cases[0].vsBaseline, "candidate");
});
