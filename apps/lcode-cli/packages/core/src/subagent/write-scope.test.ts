import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AgentErrorCode, createRootTraceContext, createSessionId } from "@lcode/contracts";
import { InMemoryRuntimeTaskRegistry } from "../runtime-task/registry.js";
import { resolveSubagentMaxTurns } from "../runtime/methods/subagent.js";
import { resolveWorkflowActorRuntimePolicy } from "./child-runtime-kernel.js";
import { createExploreSubagentPort } from "./runner.js";
import {
  findWritableScopeConflict,
  normalizeSubagentWritablePaths,
  resolveTesterFiles,
  wrapToolOperationAdmissionWithWriteScope,
} from "./write-scope.js";

function actorPolicy(writablePaths?: string[], plan = false) {
  return resolveWorkflowActorRuntimePolicy({
    actorId: "qa",
    profiles: [
      {
        name: "tester",
        source: "built-in",
        description: "test",
        systemPrompt: "",
        ...(plan ? { permissionMode: "plan" as const } : {}),
      },
    ],
    persona: { profile: "tester", readOnly: false, writablePaths },
    mandatoryDisallowedTools: [],
    workingDirectory: "/workspace",
    workspaceRoot: "/workspace",
  });
}

test("tester matches workspace-relative test files and preserves custom role semantics", () => {
  const tester = {
    name: "tester",
    description: "QA",
    systemPrompt: "",
    source: "built-in" as const,
  };
  const root = "C:/tests/project";
  const files = [
    "src/app.ts",
    "specs/feature.md",
    "../other/test_main.py",
    "src/item_test.go",
    "tests/main.rs",
  ];
  const paths = files.map((file) => root + "/" + file);
  assert.deepEqual(resolveTesterFiles(tester, paths, root), paths.slice(3));
  assert.equal(resolveTesterFiles({ ...tester, source: "user" }, paths, root), undefined);
});

test("workflow cannot weaken a plan profile with readOnly=false", () => {
  assert.equal(actorPolicy(undefined, true).effectiveReadOnly, true);
});

test("built-in tester can run tests but edits only individually assigned test files", async () => {
  const verify = actorPolicy();
  assert.ok(verify.toolDisallowlist.includes("ApplyPatch"));
  assert.ok(!verify.toolDisallowlist.includes("Bash"));
  const request = {
    toolName: "Edit",
    toolInput: { file_path: "src/a.test.ts" },
    readOnly: false,
    sideEffectScope: "workspace" as const,
    workingDirectory: "/workspace",
    workspaceRoot: "/workspace",
  };
  assert.ok(verify.toolOperationAdmission);
  const releaseRun = await verify.toolOperationAdmission.acquire({
    ...request,
    toolName: "Bash",
    toolInput: { command: "pnpm test" },
  });
  releaseRun();
  await assert.rejects(verify.toolOperationAdmission.acquire(request), /writable_paths/u);
  const scoped = actorPolicy(["src/a.test.ts", "tests", "src/a.ts", "tests/test_a.py"]);
  const admission = scoped.toolOperationAdmission;
  assert.ok(admission);
  for (const file_path of ["src/a.test.ts", "tests/test_a.py"]) {
    const release = await admission.acquire({ ...request, toolInput: { file_path } });
    release();
  }
  for (const file_path of ["tests/unassigned.ts", "src/a.ts", "src/a.test.ts/child.ts"]) {
    await assert.rejects(
      admission.acquire({ ...request, toolInput: { file_path } }),
      /writable_paths/u,
    );
  }
  await assert.rejects(
    admission.acquire({
      ...request,
      toolName: "ApplyPatch",
      toolInput: {
        patch:
          "*** Begin Patch\n*** Update File: src/a.test.ts\n*** Move to: src/a.ts\n*** End Patch",
      },
    }),
    /writable_paths/u,
  );
});

test("tiered default maxTurns gives Explore 10 and general-purpose 16 while preserving overrides", () => {
  assert.equal(resolveSubagentMaxTurns(undefined, undefined, true), 10);
  assert.equal(resolveSubagentMaxTurns(undefined, undefined, false), 16);
  assert.equal(resolveSubagentMaxTurns(undefined, 6, true), 6);
  assert.equal(resolveSubagentMaxTurns(20, 6, false), 20);
});

test("writable_paths detects exact and ancestor/descendant overlaps and ignores stale branches", () => {
  const registry = new InMemoryRuntimeTaskRegistry();
  registry.setActiveBranchGeneration(2);
  const root = "/workspace";
  const normalized = normalizeSubagentWritablePaths(["packages/ui", "packages/ui/"], root, root);
  assert.deepEqual(normalized, ["/workspace/packages/ui"]);

  registry.register({
    taskId: "agent-old-branch",
    agentId: "agent-old-branch",
    agentType: "general-purpose",
    description: "Old branch worker",
    status: "running",
    startedAt: new Date(),
    type: "local_agent",
    branchGeneration: 1,
    writablePaths: ["/workspace/packages/ui"],
  });
  assert.equal(
    findWritableScopeConflict({
      registry,
      branchGeneration: 2,
      candidatePaths: ["/workspace/packages/ui/src/a.tsx"],
      workspaceRoot: root,
    }),
    undefined,
  );

  registry.register({
    taskId: "agent-active",
    agentId: "agent-active",
    agentType: "general-purpose",
    description: "UI worker",
    status: "running",
    startedAt: new Date(),
    type: "local_agent",
    branchGeneration: 2,
    writablePaths: ["/workspace/packages/ui"],
  });

  const childConflict = findWritableScopeConflict({
    registry,
    branchGeneration: 2,
    candidatePaths: ["/workspace/packages/ui/src/Button.tsx"],
    workspaceRoot: root,
  });
  assert.equal(childConflict?.conflictingAgentId, "agent-active");

  const parentConflict = findWritableScopeConflict({
    registry,
    branchGeneration: 2,
    candidatePaths: ["/workspace/packages"],
    workspaceRoot: root,
  });
  assert.equal(parentConflict?.conflictingAgentId, "agent-active");

  assert.equal(
    findWritableScopeConflict({
      registry,
      branchGeneration: 2,
      candidatePaths: ["/workspace/packages/services"],
      workspaceRoot: root,
    }),
    undefined,
  );
});

test("write scope admission blocks out-of-scope Edit/Write while allowing in-scope writes and unrestricted reads", async () => {
  const acquired: string[] = [];
  const wrapped = wrapToolOperationAdmissionWithWriteScope(
    {
      async acquire(input) {
        acquired.push(input.toolName);
        return () => {};
      },
    },
    {
      agentId: "agent-ui",
      writablePaths: ["/workspace/packages/ui"],
      workspaceRoot: "/workspace",
    },
  );

  const releaseRead = await wrapped.acquire({
    toolName: "Read",
    toolInput: { file_path: "/workspace/packages/services/auth.ts" },
    readOnly: true,
    sideEffectScope: "none",
    workingDirectory: "/workspace",
    workspaceRoot: "/workspace",
  });
  releaseRead();

  const releaseEdit = await wrapped.acquire({
    toolName: "Edit",
    toolInput: { file_path: "packages/ui/src/view.tsx" },
    readOnly: false,
    sideEffectScope: "workspace",
    workingDirectory: "/workspace",
    workspaceRoot: "/workspace",
  });
  releaseEdit();
  assert.deepEqual(acquired, ["Read", "Edit"]);

  await assert.rejects(
    wrapped.acquire({
      toolName: "Write",
      toolInput: { file_path: "/workspace/packages/services/auth.ts" },
      readOnly: false,
      sideEffectScope: "workspace",
      workingDirectory: "/workspace",
      workspaceRoot: "/workspace",
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /outside its declared writable_paths/u);
      return true;
    },
  );
  assert.deepEqual(acquired, ["Read", "Edit"]);
});

test("runner enforces exclusive writable_paths atomically across parallel launches and releases on completion", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-write-scope-"));
  const registry = new InMemoryRuntimeTaskRegistry();
  let releaseFirst!: () => void;
  const firstEntered = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let finishFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    finishFirst = resolve;
  });
  let runs = 0;

  const port = createExploreSubagentPort({
    outputRootDir: root,
    runtimeTaskRegistry: registry,
    emitParentEvent: async () => {},
    runExploreAgent: async (request) => {
      runs += 1;
      await request.onSessionReady?.();
      if (runs === 1) {
        releaseFirst();
        await firstGate;
      }
      return { response: `done-${runs}`, traceId: request.traceContext.traceId, events: [] };
    },
  });

  const sessionId = createSessionId();
  const baseRequest = {
    sessionId,
    agentType: "general-purpose",
    description: "Edit shared dir",
    prompt: "Update files",
    workingDirectory: root,
    workspaceRoot: root,
    trace: createRootTraceContext({ sessionId }),
  };

  try {
    // 同批并发启动两个重叠 writable_paths 的子代理：只有一个能拿到租约，另一个立即报冲突。
    const [first, second] = await Promise.allSettled([
      (async () => {
        const promise = port.run({
          ...baseRequest,
          parentToolCallId: "call-1",
          writablePaths: [join(root, "src")],
        });
        await firstEntered;
        finishFirst();
        return promise;
      })(),
      port.run({
        ...baseRequest,
        parentToolCallId: "call-2",
        writablePaths: [join(root, "src", "nested.ts")],
      }),
    ]);

    const fulfilled = [first, second].filter((item) => item.status === "fulfilled");
    const rejected = [first, second].filter(
      (item): item is PromiseRejectedResult => item.status === "rejected",
    );
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(
      (rejected[0]!.reason as { context?: { code?: string } }).context?.code,
      AgentErrorCode.WRITE_SCOPE_CONFLICT,
    );

    // 第一个完成后租约自动释放，同一目录可被后续子代理再次申请。
    const third = await port.run({
      ...baseRequest,
      parentToolCallId: "call-3",
      writablePaths: [join(root, "src")],
    });
    assert.equal(third.status, "completed");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
