import assert from "node:assert/strict";
import test from "node:test";
import { projectContextForDefinition } from "@lcode/shared";
import { MessageHistoryImpl } from "../../agent/message-history.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";
import { prepareTurnProjectContext } from "./turn-project-context.js";
import { steerTurn } from "./steering-admission.js";

test("standalone user turns refresh LSP registration without expanding policy or background scope", async () => {
  for (const policy of [
    { toolAllowlist: ["Read", "LSP"] },
    { toolAllowlist: ["Read"] },
    { toolAllowlist: ["Read", "LSP"], toolDisallowlist: ["LSP"] },
  ]) {
    let enabled = false;
    let available = false;
    const { runtime, model } = createMockRuntime(policy, undefined, undefined, {
      lspPort: {
        async refresh() {
          available = enabled;
        },
        availableFor: () => available,
        query: async () => assert.fail("registration must not start a query"),
      },
    });
    const visible = () => runtime.getTools(model).filter((tool) => tool.name === "LSP").length;
    const turn = (background = false) =>
      prepareTurnProjectContext(runtime, undefined, new AbortController().signal, undefined, {
        preserveCurrentScope: background,
      });
    assert.equal(visible(), 0);
    enabled = true;
    await turn(true);
    assert.equal(visible(), 0);
    await turn();
    await turn();
    assert.equal(
      visible(),
      Number(policy.toolAllowlist.includes("LSP") && !policy.toolDisallowlist),
    );
    enabled = false;
    await turn();
    assert.equal(visible(), 0);
  }
});

test("same project route token is re-probed on each accepted user turn", async () => {
  const projectContext = projectContextForDefinition(
    { id: "p", name: "Project", primaryFolderPath: "/web", sourceFolderPaths: ["/web", "/api"] },
    { workspacePath: "/web" },
  );
  for (const member of projectContext.members) member.routeToken = `target-${member.memberId}`;
  let enabled = false;
  const { runtime } = createMockRuntime({ toolAllowlist: ["Read", "LSP"] }, undefined, undefined, {
    fileSystemPort: {} as never,
    projectNativeCall: async ({ operation }) => {
      assert.equal(operation.method, "capabilities");
      return { version: 1, extensions: enabled ? [".ts"] : [] };
    },
  });
  for (enabled of [false, true, false]) {
    await prepareTurnProjectContext(
      runtime,
      { projectContext } as never,
      new AbortController().signal,
    );
    assert.equal(runtime.registry.has("LSP"), enabled);
  }
});

test("accepted scope selects the primary command cwd while preserving the runtime project anchor", async () => {
  const project = {
    id: "p",
    name: "Project",
    primaryFolderPath: "/web",
    sourceFolderPaths: ["/web", "/api"],
    primaryMemberId: "api",
    members: [
      { id: "web", path: "/web", role: "", label: "", description: "", enabled: true },
      { id: "api", path: "/api", role: "", label: "", description: "", enabled: true },
    ],
  };
  const accepted = projectContextForDefinition(project, { workspacePath: "/web" });
  project.primaryMemberId = "web";
  const messageHistory = new MessageHistoryImpl();
  messageHistory.init("system");
  const runtime = {
    messageHistory,
    workingDirectory: "/web",
    workspaceRoot: "/web",
    setWorkingDirectory(cwd: string) {
      this.workingDirectory = cwd;
    },
    fileSystemPort: { stat: async () => ({ kind: "directory" }) },
  };
  await prepareTurnProjectContext(
    runtime as never,
    { projectContext: accepted } as never,
    new AbortController().signal,
  );
  assert.equal(runtime.workingDirectory, "/api");
  assert.equal(runtime.workspaceRoot, "/web");
  await prepareTurnProjectContext(
    runtime as never,
    { projectContext: projectContextForDefinition(project, { workspacePath: "/web" }) } as never,
    new AbortController().signal,
  );
  assert.equal(runtime.workingDirectory, "/web");
});

test("native model context includes all frozen project members without any MCP", async () => {
  const messageHistory = new MessageHistoryImpl();
  messageHistory.init("system");
  const projectContext = projectContextForDefinition(
    {
      id: "shop",
      name: "Shop",
      revision: 3,
      primaryFolderPath: "/web",
      sourceFolderPaths: ["/web", "/api"],
    },
    { workspacePath: "/web" },
  );
  const paths: string[] = [];
  const runtime = {
    messageHistory,
    setWorkingDirectory: (_cwd: string) => {},
    fileSystemPort: {
      stat: async ({ path }: { path: string }) => {
        paths.push(path);
        return { kind: "directory" };
      },
    },
  };
  await prepareTurnProjectContext(
    runtime as never,
    { projectContext } as never,
    new AbortController().signal,
  );
  assert.deepEqual(paths, ["/web", "/api"]);
  assert.match(JSON.stringify(messageHistory.borrowReadOnlyRuntimeEntries()), /\/api/);
  assert.match(
    JSON.stringify(messageHistory.borrowReadOnlyRuntimeEntries()),
    /"revision\\": 3|"revision":3/,
  );
  await prepareTurnProjectContext(
    runtime as never,
    { projectContext } as never,
    new AbortController().signal,
  );
  assert.equal(
    messageHistory
      .borrowReadOnlyRuntimeEntries()
      .filter((entry) => entry.metadata?.source === "project_scope").length,
    1,
  );
  runtime.fileSystemPort.stat = async () => {
    throw new Error("Directory removed after admission");
  };
  await assert.rejects(
    prepareTurnProjectContext(
      runtime as never,
      { projectContext } as never,
      new AbortController().signal,
    ),
    /removed after admission/,
  );
});

test("guide retains the active project scope and queues changes for the next turn", async () => {
  const projectContext = projectContextForDefinition(
    {
      id: "p",
      name: "Project",
      revision: 1,
      primaryFolderPath: "/web",
      sourceFolderPaths: ["/web", "/api"],
    },
    { workspacePath: "/web" },
  );
  const messageHistory = new MessageHistoryImpl();
  messageHistory.init("system");
  const runtime = {
    messageHistory,
    setWorkingDirectory: (_cwd: string) => {},
    fileSystemPort: { stat: async () => ({ kind: "directory" }) },
    sessionId: "chat",
    activeTurn: {
      turnId: "turn",
      steerable: true,
      traceContext: { traceId: "trace" },
      pendingInputs: [] as Array<{ delivery?: string; intent?: { fallbackReasonCode?: string } }>,
    },
    appendEvent: async () => {},
    createPendingInputId: () => "input",
  };
  await prepareTurnProjectContext(
    runtime as never,
    { projectContext } as never,
    new AbortController().signal,
  );
  await steerTurn.call(
    runtime as never,
    { input: "same scope", delivery: "guide", intent: { projectContext } } as never,
  );
  assert.equal(runtime.activeTurn.pendingInputs[0]?.delivery, "guide");
  await steerTurn.call(
    runtime as never,
    {
      input: "changed scope",
      delivery: "guide",
      intent: { projectContext: { ...projectContext, revision: 2 } },
    } as never,
  );
  assert.equal(runtime.activeTurn.pendingInputs[1]?.delivery, "queue");
  assert.equal(
    runtime.activeTurn.pendingInputs[1]?.intent?.fallbackReasonCode,
    "guide.projectScopeChanged",
  );
  await steerTurn.call(
    runtime as never,
    { input: "/memory release", delivery: "guide", intent: { projectContext } } as never,
  );
  assert.equal(runtime.activeTurn.pendingInputs[2]?.delivery, "queue");
  await steerTurn.call(
    runtime as never,
    { input: "/learn --memory release", delivery: "guide", intent: { projectContext } } as never,
  );
  assert.equal(runtime.activeTurn.pendingInputs[3]?.delivery, "queue");
});

test("unchanged project_scope stays pinned in-place across turns and revisions append without shifting prefix", async () => {
  const rev1 = projectContextForDefinition(
    {
      id: "p",
      name: "Project",
      revision: 1,
      primaryFolderPath: "/web",
      sourceFolderPaths: ["/web", "/api"],
    },
    { workspacePath: "/web" },
  );
  const rev2 = projectContextForDefinition(
    {
      id: "p",
      name: "Project",
      revision: 2,
      primaryFolderPath: "/web",
      sourceFolderPaths: ["/web", "/api"],
    },
    { workspacePath: "/web" },
  );
  const messageHistory = new MessageHistoryImpl();
  messageHistory.init("system");
  const runtime = {
    messageHistory,
    setWorkingDirectory: (_cwd: string) => {},
    fileSystemPort: { stat: async () => ({ kind: "directory" }) },
    sessionId: "chat",
    activeTurn: {
      turnId: "turn",
      steerable: true,
      traceContext: { traceId: "trace" },
      pendingInputs: [] as Array<{ delivery?: string; intent?: { fallbackReasonCode?: string } }>,
    },
    appendEvent: async () => {},
    createPendingInputId: () => "input",
  };

  messageHistory.addUser("turn 1 prompt");
  await prepareTurnProjectContext(
    runtime as never,
    { projectContext: rev1 } as never,
    new AbortController().signal,
  );
  messageHistory.addAssistant("turn 1 reply");
  const beforeEntries = messageHistory.borrowReadOnlyRuntimeEntries().slice();
  const rev1Index = beforeEntries.findIndex((entry) => entry.metadata?.source === "project_scope");
  const replyIndex = beforeEntries.findIndex(
    (entry) => entry.kind !== "attachment" && entry.message.content === "turn 1 reply",
  );
  assert.ok(rev1Index >= 0);
  assert.ok(replyIndex > rev1Index);

  // Turn 2 with identical project_scope must keep the prefix indices intact (no delete + re-append).
  messageHistory.addUser("turn 2 prompt");
  await prepareTurnProjectContext(
    runtime as never,
    { projectContext: structuredClone(rev1) } as never,
    new AbortController().signal,
  );
  const afterSameScope = messageHistory.borrowReadOnlyRuntimeEntries();
  assert.equal(
    afterSameScope.findIndex((entry) => entry.metadata?.source === "project_scope"),
    rev1Index,
  );
  assert.equal(
    afterSameScope.findIndex(
      (entry) => entry.kind !== "attachment" && entry.message.content === "turn 1 reply",
    ),
    replyIndex,
  );
  assert.equal(
    afterSameScope.filter((entry) => entry.metadata?.source === "project_scope").length,
    1,
  );

  // Turn 3 with changed revision appends the updated scope at the tail without shifting earlier indices,
  // and steerTurn checks against the latest scope entry.
  messageHistory.addUser("turn 3 prompt");
  await prepareTurnProjectContext(
    runtime as never,
    { projectContext: rev2 } as never,
    new AbortController().signal,
  );
  const afterRev2 = messageHistory.borrowReadOnlyRuntimeEntries();
  assert.equal(
    afterRev2.findIndex(
      (entry) => entry.kind !== "attachment" && entry.message.content === "turn 1 reply",
    ),
    replyIndex,
  );
  assert.equal(afterRev2.at(-1)?.metadata?.source, "project_scope");
  assert.equal(afterRev2.filter((entry) => entry.metadata?.source === "project_scope").length, 2);
  await steerTurn.call(
    runtime as never,
    { input: "guide matching rev2", delivery: "guide", intent: { projectContext: rev2 } } as never,
  );
  assert.equal(runtime.activeTurn.pendingInputs[0]?.delivery, "guide");
  await steerTurn.call(
    runtime as never,
    { input: "guide stale rev1", delivery: "guide", intent: { projectContext: rev1 } } as never,
  );
  assert.equal(runtime.activeTurn.pendingInputs[1]?.delivery, "queue");
  assert.equal(
    runtime.activeTurn.pendingInputs[1]?.intent?.fallbackReasonCode,
    "guide.projectScopeChanged",
  );
});
