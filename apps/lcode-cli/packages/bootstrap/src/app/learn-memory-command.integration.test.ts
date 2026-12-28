import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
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
  const alternate = resolveProjectMemoryRoot({
    ...memory,
    workspacePath: root,
    storageLocation: "profile",
  });
  // 先完成首次存储位置切换，避免初始化迁移把用于比对的旧文件复制到活动根。
  const fileSystemPort = createNodeFileSystemAdapter();
  await fileSystemPort.projectMemory!.prepareStorage!({ ...memory, workspacePath: root });
  await mkdir(alternate, { recursive: true });
  await writeFile(join(alternate, "legacy.md"), "UNREAD_ALTERNATE_CONTENT");
  await writeFile(join(alternate, "release.md"), "UNREAD_ALTERNATE_CONTENT");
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
    ["Read", { file_path: join(active, "MEMORY.md") }],
    [maintain, { action: "read", fileName: "MEMORY.md" }],
    ["Read", { file_path: join(alternate, "legacy.md") }],
    [maintain, { action: "read", target: "release.md" }],
    [maintain, { action: "write", fileName: "release.md", content: "wrong", reason: "extra" }],
    [maintain, { action: "read", fileName: "legacy.md" }],
    [maintain, { action: "read", fileName: "release.md" }],
  ] as const;
  let step = 0;
  let visible: string[] = [];
  const requests: ModelRequest[] = [];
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
      requests.push(req);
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
      fileSystemPort,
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
  await assert.rejects(readFile(join(active, "legacy.md")), { code: "ENOENT" });
  assert.equal(await readFile(join(active, "release.md"), "utf8"), note);
  assert.equal(await readFile(join(active, "MEMORY.md"), "utf8"), index);
  const first = requests[0]!;
  const prompt = JSON.stringify(first.messages);
  assert.match(prompt, /alternateDiff/);
  assert.match(prompt, /metadata only/i);
  assert.doesNotMatch(prompt, /Compare both stores|UNREAD_ALTERNATE_CONTENT/);
  assert.match(first.tools!.find((tool) => tool.name === "Read")!.description!, /AGENTS\.md/);
  const memorySchema = JSON.stringify(
    first.tools!.find((tool) => tool.name === maintain)!.inputSchema,
  );
  assert.doesNotMatch(memorySchema, /delete_empty|retire_invalid|"reason"/);
  const resultAfter = (step: number) =>
    JSON.stringify(requests[step]!.messages.filter((m) => m.role === "tool").at(-1));
  assert.match(resultAfter(12), /MemoryMaintenance.*fileName/);
  assert.match(resultAfter(13), /release\.md/);
  assert.match(resultAfter(14), /alternateDiff/);
  assert.doesNotMatch(resultAfter(14), /ToolSearch|UNREAD_ALTERNATE_CONTENT/);
  assert.match(resultAfter(15), /activeInventory.*fileName/);
  assert.match(resultAfter(16), /write takes only fileName and content/);
  assert.match(resultAfter(17), /alternateDiff/);
  assert.match(resultAfter(18), /发布流程需要检查构建产物/);
  assert.doesNotMatch(
    JSON.stringify(requests.map((req) => req.messages)),
    /UNREAD_ALTERNATE_CONTENT/,
  );
  assert.equal(await readFile(join(alternate, "legacy.md"), "utf8"), "UNREAD_ALTERNATE_CONTENT");
  assert.equal(await readFile(join(alternate, "release.md"), "utf8"), "UNREAD_ALTERNATE_CONTENT");
  assert.match(response, /主题召回复核[^\n]*1\/1[^\n]*release\.md/);
  const review = await runtime.executeTurn(command);
  assert.match(review.response, /已有记忆命中[^\n]*release\.md/);
  assert.equal(approvals.length, 6);
});
