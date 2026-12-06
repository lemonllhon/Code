import assert from "node:assert/strict";
import test from "node:test";
import {
  InMemorySessionEventStore,
  type AgentObservedFile,
  type SessionId,
  type WorkspaceId,
} from "@lcode/contracts";
import { AgentRuntime } from "@lcode/core";
import { collectWorkflowActorObservedFiles } from "./workflow-driver-cleanup.js";
import { workflowActorToolPolicy } from "./workflow-actor-tools.js";
import type { SessionState } from "./workflow-driver-types.js";

test("workflowActorToolPolicy readOnly mode strips Edit, Write, and NotebookEdit alongside mandatory disallowances", () => {
  const policy = workflowActorToolPolicy({
    readOnly: true,
    extraDisallowedTools: ["WebFetch"],
    toolAllowlist: ["Read", "Grep"],
  });
  const disallowed = new Set(policy.toolDisallowlist);
  assert.equal(disallowed.has("Edit"), true);
  assert.equal(disallowed.has("Write"), true);
  assert.equal(disallowed.has("NotebookEdit"), true);
  assert.equal(disallowed.has("CreateWorkflow"), true);
  assert.equal(disallowed.has("WebFetch"), true);
  assert.deepEqual(policy.toolAllowlist, ["Read", "Grep"]);
});

test("collectWorkflowActorObservedFiles merges actor runtimes, prioritizes modified files, and keeps parent readFileState isolated", () => {
  const mockSession = (files: AgentObservedFile[]): SessionState =>
    ({
      sessionId: "sess-actor" as SessionId,
      runtime: {
        extractObservedFiles: () => files,
      },
    }) as unknown as SessionState;

  const aggregated = collectWorkflowActorObservedFiles(
    [
      mockSession([
        { file_path: "/repo/src/read-only.ts", revisionId: "r1" },
        { file_path: "/repo/src/shared.ts", revisionId: "r2" },
      ]),
      mockSession([
        { file_path: "/repo/src/shared.ts", modified: true, revisionId: "r3" },
        { file_path: "/repo/src/edited.ts", modified: true, revisionId: "r4" },
      ]),
    ],
    "/repo",
  );

  assert.equal(aggregated.length, 3);
  assert.equal(aggregated[0]!.modified, true);
  assert.equal(aggregated[1]!.modified, true);
  assert.equal(aggregated[2]!.file_path, "/repo/src/read-only.ts");

  // 验证父 AgentRuntime.recordExternalObservedFiles 仅写入 subagentEvidenceIndex，绝不污染 readFileState
  const parentRuntime = new AgentRuntime(
    "sess-parent" as SessionId,
    { workingDirectory: "/repo", workspaceIdentity: "ws-repo" as WorkspaceId },
    {
      eventStore: new InMemorySessionEventStore(),
      modelFactory: () => {
        throw new Error("not used in evidence bridge test");
      },
    },
  );
  parentRuntime.recordExternalObservedFiles("run-1", "ws-repo", aggregated);
  const internal = parentRuntime as unknown as {
    readFileState: Map<string, unknown>;
    subagentEvidenceIndex: { size: number; list(ws?: string): AgentObservedFile[] };
  };
  assert.equal(internal.readFileState.size, 0, "parent readFileState must stay untouched");
  assert.equal(internal.subagentEvidenceIndex.size, 3);
  assert.equal(
    internal.subagentEvidenceIndex
      .list("ws-repo")
      .some((f) => f.file_path === "/repo/src/edited.ts"),
    true,
  );
});
