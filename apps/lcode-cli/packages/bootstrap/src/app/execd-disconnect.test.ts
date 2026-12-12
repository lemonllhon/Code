import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createDaemonExecutionAdapter, resolveExecdBinaryPath } from "@lcode/adapters/exec";
import { builtInTools, type ToolExecutionContext } from "@lcode/core";

// 代理只在真实 daemon 已回复后切断测试管道；磁盘标记由实际内建执行器写入。
test("real daemon completes a write but a lost terminal frame yields unknown for run and batch", async (t) => {
  const binary = resolveExecdBinaryPath({ allowDevRepoFallback: true });
  assert.ok(binary, "build lcode-execd before running IPC tests");
  const cwd = await mkdtemp(join(tmpdir(), "lcode-disconnect-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const relay = join(cwd, "relay.cjs");
  await writeFile(
    relay,
    `
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const daemon = spawn(${JSON.stringify(binary)}, [], {stdio: ['pipe','pipe','inherit']});
process.stdin.pipe(daemon.stdin);
createInterface({input: daemon.stdout}).on('line', line => {
  const {event} = JSON.parse(line);
  if (event === 'completed' || event === 'batch_completed') { daemon.stdin.end(); return; }
  if (event !== 'started') process.stdout.write(line + String.fromCharCode(10));
});
daemon.on('close', () => process.exit(0));
`,
  );
  const adapter = createDaemonExecutionAdapter({
    workspaceRoot: cwd,
    execdBinaryPath: process.execPath,
    processEnv: {
      ...process.env,
      NODE_OPTIONS: `--require=${JSON.stringify(relay.split("\\").join("/"))}`,
    },
  });
  t.after(() => adapter.close?.());
  const context: ToolExecutionContext = {
    abortSignal: new AbortController().signal,
    sessionId: "fixture" as ToolExecutionContext["sessionId"],
    turnId: "turn" as ToolExecutionContext["turnId"],
    toolCallId: "call" as ToolExecutionContext["toolCallId"],
    traceId: "trace" as ToolExecutionContext["traceId"],
    spanId: "span" as ToolExecutionContext["spanId"],
    workingDirectory: cwd,
    workspaceRoot: cwd,
    executionPort: adapter,
  };
  const bash = builtInTools.find((tool) => tool.metadata.name === "Bash")!;
  const batch = builtInTools.find((tool) => tool.metadata.name === "BashBatch")!;
  const result = await bash.handler({ command: "echo marker >> one.txt" }, context);
  assert.match(JSON.stringify(result), /outcome_unknown/);
  assert.equal((await readFile(join(cwd, "one.txt"), "utf8")).trim(), "marker");
  await assert.rejects(async () => batch.handler({ cmds: ["echo marker >> two.txt"] }, context), {
    code: "outcome_unknown",
  });
  assert.equal((await readFile(join(cwd, "two.txt"), "utf8")).trim(), "marker");
});
