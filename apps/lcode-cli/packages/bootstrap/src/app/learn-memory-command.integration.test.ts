import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createNodeFileSystemAdapter, createSqliteSessionStore } from "@lcode/adapters";
import {
  createInMemorySessionEventStore,
  type Model,
  type ModelRequest,
  type PermissionBrokerRequest,
  type SessionId,
} from "@lcode/contracts";
import { AgentRuntime, resolveProjectMemoryRoot } from "@lcode/core";

test("/learn --memory confirms each write even in yolo and checks the saved topic", async (t) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "learn-memory-"));
  const memory = {
    enabled: true,
    use: true,
    storageLocation: "workspace" as const,
    cliStorageRoot: join(root, "profile"),
    workspaceIdentity: "fixture-project",
  };
  const active = resolveProjectMemoryRoot({ ...memory, workspacePath: root });
  const command = "/learn --memory 发布流程";
  const note = "---\ndescription: 发布流程\ntype: project\n---\n发布流程需要检查构建产物。";
  const index = "- [发布流程](release.md)";
  const config = "ManagePromptConfig";
  const maintain = "MemoryMaintenance";
  const inspect = { action: "inspect", target: "personalRule" };
  const rule = {
    ...inspect,
    action: "apply",
    expectedRevision: "v1",
    changes: { content: "核对清单" },
  };
  const calls = [
    [config, inspect],
    [config, rule],
    [config, inspect],
    [maintain, { action: "write", fileName: "denied.md", content: "not approved" }],
    [maintain, { action: "write", fileName: "release.md", content: note }],
    [maintain, { action: "write", fileName: "MEMORY.md", content: index }],
    ["Write", { file_path: join(root, "AGENTS.md"), content: "approved rules" }],
    ["Write", { file_path: join(root, "other.md"), content: "outside scope" }],
    ["Write", { file_path: join(active, "AGENTS.md"), content: "wrong store" }],
    ["Write", { file_path: join(root, "AGENTS.md"), content: "project rules" }],
    ["Read", { file_path: join(root, "AGENTS.md") }],
  ] as const;
  let step = 0;
  let visible: string[] = [];
  const model = {
    providerId: "fixture",
    modelId: "review",
    displayName: "Fixture",
    optionSpecs: { maxOutputTokens: { max: 16384 } },
    options: {},
    properties: {
      contextWindow: 100000,
      inputFormat: { supportsText: true },
      supportsMidConversationSystem: true,
    },
    bind: () => model,
    async generateText(req: ModelRequest) {
      if (!step) visible = req.tools?.map((tool) => tool.name) ?? [];
      const call = visible.includes(maintain) && calls[step++];
      return call
        ? {
            text: "",
            finishReason: "tool-calls",
            usage: {},
            toolCalls: [{ id: `learn_${step}`, name: call[0], input: call[1] }],
          }
        : { text: "Review finished.", finishReason: "stop", usage: {} };
    },
  } as unknown as Model;
  const store = createSqliteSessionStore({ dbPath: join(root, "session.db") });
  const sessionId = "sess_learn_memory_fixture" as SessionId;
  const approvals: PermissionBrokerRequest[] = [];
  const host: string[] = [];
  const runtime = new AgentRuntime(
    sessionId,
    {
      workingDirectory: root,
      workspacePath: root,
      language: "zh-CN",
      mode: "yolo",
      memory,
      modelSelection: { providerId: "fixture", modelId: "review" },
      modelStreaming: "off",
      compact: { enabled: false },
      mcp: { enabled: false },
      subagents: { enabled: false },
      titleGeneration: { enabled: false },
    },
    {
      sessionStore: store,
      fileSystemPort: createNodeFileSystemAdapter(),
      modelFactory: () => model,
      eventStore: createInMemorySessionEventStore(),
      projectPromptConfig: async (input) => {
        host.push(input.action);
        return host.includes("apply")
          ? { revision: "v2", snapshot: rule.changes }
          : { revision: "v1", snapshot: {} };
      },
      permissionBroker: {
        requestPermission: async (request) => {
          approvals.push(request);
          // 同一轮里即使审批答复改写了工具参数，实际执行也必须仍在规则文件范围内。
          if (request.toolCallId === "learn_7")
            return {
              decision: "modify",
              modifiedInput: { file_path: join(root, "redirected.md"), content: "not approved" },
            };
          return { decision: request.toolCallId === "learn_4" ? "deny" : "allow" };
        },
      },
    },
  );
  t.after(async () => {
    runtime.beginShutdown();
    await store.close();
    await rm(root, { recursive: true, force: true });
  });

  const { response } = await runtime.executeTurn(command);
  for (const tool of [maintain, config, "Read"]) assert.ok(visible.includes(tool), tool);
  assert.ok(!visible.includes("Bash"));
  assert.deepEqual(host, ["inspect", "apply", "inspect"]);
  assert.deepEqual(
    approvals.map((r) => r.toolCallId),
    ["learn_2", "learn_4", "learn_5", "learn_6", "learn_7", "learn_10"],
  );
  assert.ok(approvals.every((r) => r.optionsPolicy === "no-always-allow"));
  assert.deepEqual(approvals[4]?.input, calls[6][1]);
  await assert.rejects(readFile(join(root, "other.md")), { code: "ENOENT" });
  await assert.rejects(readFile(join(root, "redirected.md")), { code: "ENOENT" });
  await assert.rejects(readFile(join(active, "AGENTS.md")), { code: "ENOENT" });
  assert.equal(await readFile(join(root, "AGENTS.md"), "utf8"), "project rules");
  await assert.rejects(readFile(join(active, "denied.md")), { code: "ENOENT" });
  assert.equal(await readFile(join(active, "release.md"), "utf8"), note);
  assert.equal(await readFile(join(active, "MEMORY.md"), "utf8"), index);
  assert.match(response, /主题召回复核[^\n]*1\/1[^\n]*release\.md/);
  const review = await runtime.executeTurn(command);
  assert.match(review.response, /已有记忆命中[^\n]*release\.md/);
  assert.equal(approvals.length, 6);
});
