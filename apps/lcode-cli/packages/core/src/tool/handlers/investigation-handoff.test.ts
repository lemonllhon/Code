import assert from "node:assert/strict";
import test from "node:test";
import type { ToolExecutionContext } from "../execution-context.js";
import { createReadFileStateKey } from "../read-file-state.js";
import { buildInvestigationHandoff } from "./investigation-handoff.js";
import { AgentInputSchema } from "@lcode/contracts";
import { agentToolEntry } from "./agent.js";
import { createToolExecutionContext } from "../executor/call-execution-context.js";
import { ToolRegistryImpl } from "../registry.js";

test("handoff reuses only scoped matching read snapshots and never seeds child edit state or performs IO", () => {
  const map = new Map([
    [
      createReadFileStateKey("/fixture/src/view.ts", 1, 100),
      {
        path: "/fixture/src/view.ts",
        content: "a".repeat(6000),
        offset: 1,
        limit: 100,
        revisionId: "v1",
        isPartialView: false,
        readAt: new Date(0),
      },
    ],
  ]);
  const context = {
    workingDirectory: "/fixture",
    workspaceRoot: "/fixture",
    readFileState: map,
  } as unknown as ToolExecutionContext;
  const input = {
    remainingQuestion: "Find the remaining owner",
    evidence: [
      { file_path: "/fixture/src/view.ts", offset: 1, limit: 100, revisionId: "v1" },
      { file_path: "/fixture/src/view.ts", offset: 1, limit: 100, revisionId: "v2" },
      { file_path: "/outside/secret.ts" },
      { file_path: "/fixture/missing.ts" },
    ],
  };
  const text = buildInvestigationHandoff(input, context);
  assert.match(text, /read_snapshot/);
  assert.match(text, /stale/);
  assert.match(text, /unavailable/);
  assert.match(text, /not permission/i);
  assert.ok(text.length < 5000);
  assert.equal(map.size, 1);
  assert.equal(map.values().next().value?.content.length, 6000);
});

test("Agent launch carries bounded evidence through foreground/background prompts and keeps legacy bytes", async () => {
  const prompts: string[] = [];
  const modes: boolean[] = [];
  const context = {
    workingDirectory: "/fixture",
    workspaceRoot: "/fixture",
    readFileState: new Map(),
    subagentPort: {
      launch: async (request: { prompt: string; runInBackground?: boolean }) => {
        prompts.push(request.prompt);
        modes.push(request.runInBackground === true);
        return {};
      },
    },
  } as unknown as ToolExecutionContext;
  await agentToolEntry.handler({ description: "Legacy", prompt: "unchanged" }, context);
  for (const run_in_background of [false, true]) {
    await agentToolEntry.handler(
      {
        description: "Scoped",
        prompt: "remaining task",
        run_in_background,
        investigation: {
          remainingQuestion: "unresolved owner",
          evidence: [{ file_path: "/fixture/missing" }],
        },
      },
      context,
    );
  }
  assert.equal(prompts[0], "unchanged");
  assert.match(prompts[1]!, /unresolved owner/);
  assert.match(prompts[2]!, /unavailable/);
  assert.deepEqual(modes, [false, false, true]);
});

test("handoff input is bounded, legacy Agent input remains valid and partial views are not reusable", () => {
  assert.ok(AgentInputSchema.safeParse({ description: "Legacy", prompt: "Task" }).success);
  assert.equal(
    AgentInputSchema.safeParse({
      description: "Task",
      prompt: "Task",
      investigation: {
        remainingQuestion: "x",
        evidence: Array.from({ length: 9 }, () => ({ file_path: "/fixture/a" })),
      },
    }).success,
    false,
  );
  const context = {
    workingDirectory: "/fixture",
    workspaceRoot: "/fixture",
    readFileState: new Map([
      [
        createReadFileStateKey("/fixture/a", 1, undefined),
        { path: "/fixture/a", content: "partial secret", readAt: new Date(), isPartialView: true },
      ],
    ]),
  } as unknown as ToolExecutionContext;
  const text = buildInvestigationHandoff(
    { remainingQuestion: "x", evidence: [{ file_path: "/fixture/a" }] },
    context,
  );
  assert.match(text, /unavailable/);
  assert.doesNotMatch(text, /partial secret/);
});

test("same paths on different project members use only that member's existing read map", () => {
  const reads = new Map([
    [
      createReadFileStateKey("/fixture/a", 1, undefined),
      {
        path: "/fixture/a",
        content: "member-two snapshot",
        readAt: new Date(0),
        isPartialView: false,
      },
    ],
  ]);
  const context = {
    workingDirectory: "/fixture",
    workspaceRoot: "/fixture",
    readFileState: new Map(),
    resolveInvestigationReadScope: (ref: { projectMemberId?: string }) => {
      if (ref.projectMemberId !== "two") throw new Error("unavailable selector");
      return {
        workingDirectory: "/fixture",
        workspaceRoot: "/fixture",
        workspaceIdentity: "fixture-identity-two",
        readFileState: reads,
      };
    },
  } as unknown as ToolExecutionContext;
  const text = buildInvestigationHandoff(
    {
      remainingQuestion: "x",
      evidence: [
        { file_path: "/fixture/a", projectMemberId: "two" },
        { file_path: "/fixture/a", projectMemberId: "missing" },
      ],
    },
    context,
  );
  assert.match(text, /member-two snapshot/);
  assert.match(text, /fixture-identity-two/);
  assert.match(text, /unavailable/);
});

test("real executor context borrows the original selected read scope without IO or cross-host identity fallback", () => {
  const reads = new Map();
  const context = createToolExecutionContext({
    deps: {
      registry: new ToolRegistryImpl(),
      getWorkingDirectory: () => "/origin",
      getWorkspaceRoot: () => "/origin",
      workspaceIdentity: "origin-remote",
      readFileState: new Map(),
      resolveProjectToolScope: (_name: string, ref: { projectMemberId?: string }) =>
        ref.projectMemberId === "local"
          ? {
              readFileState: reads,
              workspaceIdentity: undefined,
              getWorkingDirectory: () => "/local",
              getWorkspaceRoot: () => "/local",
            }
          : undefined,
    },
    canonicalToolCall: { id: "call", name: "Agent", input: {} },
    traceContext: { traceId: "trace" },
    traceId: "trace",
    abortSignal: new AbortController().signal,
  } as unknown as Parameters<typeof createToolExecutionContext>[0]);
  const scope = context.resolveInvestigationReadScope!({
    file_path: "/local/a",
    projectMemberId: "local",
  });
  assert.equal(scope.readFileState, reads);
  assert.equal(scope.workspaceIdentity, undefined);
  assert.equal(scope.workspaceRoot, "/local");
  assert.throws(() =>
    context.resolveInvestigationReadScope!({ file_path: "/origin/a", projectMemberId: "missing" }),
  );
});

test("a Windows cache key cannot lend a differently cased POSIX target file", () => {
  const context = {
    workingDirectory: "/fixture",
    workspaceRoot: "/fixture",
    readFileState: new Map([
      [
        createReadFileStateKey("/fixture/Upper", 1, undefined),
        {
          path: "/fixture/upper",
          content: "must stay isolated",
          readAt: new Date(0),
          isPartialView: false,
        },
      ],
    ]),
  } as unknown as ToolExecutionContext;
  const text = buildInvestigationHandoff(
    { remainingQuestion: "x", evidence: [{ file_path: "/fixture/Upper" }] },
    context,
  );
  assert.match(text, /unavailable/);
  assert.doesNotMatch(text, /must stay isolated/);
});
