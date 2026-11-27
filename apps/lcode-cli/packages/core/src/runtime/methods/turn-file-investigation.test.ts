import assert from "node:assert/strict";
import test from "node:test";
import { observeFileInvestigation, type FileInvestigation } from "./turn-file-investigation.js";
import { handleToolCallAnomalyWarnings } from "./turn-tool-warnings.js";
import type { RegularTurnLoopState } from "./turn-loop-state.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { ModelToolCall, ToolExecutionResult } from "../deps.js";

const scope = { cwd: "C:/Project A" };
const attempt = (id: number, name: string, input: unknown, output: unknown) => {
  const call = { id: String(id), name, input } as ModelToolCall;
  const result: ToolExecutionResult = {
    toolCallId: call.id,
    toolName: name,
    output,
    success: true,
    startedAt: new Date(),
    completedAt: new Date(),
    durationMs: 0,
  };
  return { call, result };
};
const shell = (id: number, file: string) =>
  attempt(
    id,
    "Bash",
    {
      command: `cd 'C:/Project A'; node -e 'const fs=require("fs");const t=fs.readFileSync("${file}","utf8");console.log(t.slice(${id},${id + 1}))'`,
    },
    { exitCode: 0, stdout: "evidence" },
  );

test("unique Windows commands revisiting a small set produce a single progress reminder", () => {
  const state: FileInvestigation = {};
  const notices = Array.from({ length: 18 }, (_, i) => {
    const { call, result } = shell(i, i % 2 ? "a.js" : "b.js");
    return observeFileInvestigation(state, [call], [result], scope);
  }).filter(Boolean);
  assert.equal(notices.length, 1);
  assert.match(notices[0]!, /Reading review/);
});

test("the Runtime keeps a treatment reminder only when opted in", async () => {
  for (const fileInvestigationReview of [false, true]) {
    const runtime = {
      workingDirectory: scope.cwd,
      config: { modelAnomalyGuard: { fileInvestigationReview } },
    } as AgentRuntimeInternal;
    const state = { repeatedToolCallStreakCount: 0 } as RegularTurnLoopState;
    for (let i = 0; i < 8; i++) {
      const { call, result } = shell(i, "app.js");
      await handleToolCallAnomalyWarnings(runtime, state, {
        modelTraceContext: {} as never,
        toolCalls: [call],
        results: [result],
      });
    }
    assert.equal(Boolean(state.fileInvestigation?.pending), fileInvestigationReview);
  }
});

test("opaque or mixed scripts, failed commands and duplicate results are ignored", () => {
  const state: FileInvestigation = {};
  for (let i = 0; i < 10; i++) {
    const mixed = shell(i, "app.js");
    mixed.call.input = {
      command: (mixed.call.input as { command: string }).command.replace(
        "console.log",
        'fs.writeFileSync("other",t);console.log',
      ),
    };
    assert.equal(observeFileInvestigation(state, [mixed.call], [mixed.result], scope), undefined);
    const failed = shell(i + 20, "app.js");
    failed.result.output = { exitCode: 1, stdout: "partial" };
    assert.equal(observeFileInvestigation(state, [failed.call], [failed.result], scope), undefined);
  }
  const settled = shell(99, "app.js");
  for (let i = 0; i < 10; i++)
    assert.equal(
      observeFileInvestigation(state, [settled.call], [settled.result], scope),
      undefined,
    );
  assert.equal(state.steps?.filter((step) => step.targets.length).length, 1);
});

test("independent parallel reads and advancing ranges do not remind", () => {
  const state: FileInvestigation = {};
  const batch = Array.from({ length: 12 }, (_, i) => shell(i, `file${i}.js`));
  assert.equal(
    observeFileInvestigation(
      state,
      batch.map((x) => x.call),
      batch.map((x) => x.result),
      scope,
    ),
    undefined,
  );
  for (let i = 1; i <= 12; i++) {
    const { call, result } = attempt(
      i + 20,
      "Read",
      { file_path: "C:/Project A/a.js" },
      {
        type: "text",
        filePath: "C:/Project A/a.js",
        startLine: i * 10,
        numLines: 10,
        content: "line",
      },
    );
    assert.equal(observeFileInvestigation(state, [call], [result], scope), undefined);
  }
});
