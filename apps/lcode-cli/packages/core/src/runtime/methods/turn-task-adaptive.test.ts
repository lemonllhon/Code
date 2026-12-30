import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  createFileSystemError,
  SessionEventType,
  type FileSystemPort,
  type ModelToolCall,
} from "@lcode/contracts";
import { bashToolEntry } from "../../tool/handlers/bash.js";
import type { AgentRuntime } from "../agent-runtime.js";
import { createMockRuntime } from "./lint-runtime-fixture.js";

const modes = ["desktop-continuous", "web-remote-replayable"] as const;
const hint =
  /Optional checks within|Within the authorized scope|unaffected|\baffected path|exit alone|nonzero code/;

async function fixture(t: TestContext, deliveryKind: (typeof modes)[number]) {
  const root = await mkdtemp(join(tmpdir(), "lcode-adaptive-task-"));
  const target = join(root, "target.ts");
  const source = join(root, "source.ts");
  const writes: string[] = [];
  const read = async ({ path }: { path: string }) => {
    if (path !== source)
      throw createFileSystemError({ code: "not_found", message: "Fixture file missing" });
    return {
      path,
      content: "old",
      encoding: "utf8",
      revision: { id: "read", sizeBytes: 3 },
      sizeBytes: 3,
      bytesRead: 3,
      startLine: 1,
      endLine: 1,
      totalLines: 1,
      hasMoreLines: false,
      truncated: false,
    };
  };
  // 保留真实 Write 的写入回执和执行器检查，只把文件读写和外部命令换成隔离的模拟实现。
  const { runtime, model, storedEvents } = createMockRuntime(
    {
      mode: "yolo",
      clientMode: deliveryKind,
      deliveryKind,
      workingDirectory: root,
      toolAllowlist: ["Read", "Write", "Bash"],
      modelStreaming: "off",
    },
    undefined,
    undefined,
    {
      fileSystemPort: {
        stat: async ({ path }: { path: string }) => ({
          path,
          kind: "file",
          sizeBytes: 3,
          mtimeMs: 1,
        }),
        readTextFile: read,
        readTextFileRange: read,
        writeTextFile: async ({ path, content }: { path: string; content: string }) => {
          assert.equal(path, target);
          writes.push(content);
          return { path, bytesWritten: content.length, revision: { id: "written" } };
        },
      } as unknown as FileSystemPort,
    },
  );
  t.after(async () => {
    try {
      await (runtime as unknown as AgentRuntime).closeBrowserSession();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  runtime.registry.register(
    {
      ...bashToolEntry,
      handler: async () => ({
        stdout: "",
        stderr: "",
        status: writes.length ? "completed" : "failed",
        exitCode: writes.length ? 0 : 1,
        interrupted: false,
      }),
    },
    { silentDuplicateWarning: true },
  );
  const actions = {
    Read: { file_path: source },
    Write: { file_path: target, content: "new" },
    Bash: { command: "fixture-check" },
  };
  let sequence = 0;
  async function turn(query: string, ...steps: (keyof typeof actions)[]) {
    const messages: string[] = [];
    model.generateText = async (request) => {
      const name = steps[messages.length];
      messages.push(JSON.stringify(request.messages));
      if (!name) return { text: "Done", finishReason: "stop", usage: {} };
      const call: ModelToolCall = { name, input: actions[name], id: "step-" + ++sequence };
      return { text: "", finishReason: "tool-calls", toolCalls: [call], usage: {} };
    };
    await runtime.executeTurn(query);
    assert.equal(messages.length, steps.length + 1);
    assert.equal(
      storedEvents.some((e) => e.type === SessionEventType.ToolCallError),
      false,
    );
    assert.doesNotMatch(JSON.stringify(storedEvents), hint);
    assert.doesNotMatch(
      JSON.stringify(runtime.messageHistory.borrowReadOnlyRuntimeEntries()),
      hint,
    );
    return messages;
  }
  return { turn, writes };
}

for (const mode of modes) {
  test(mode + " scopes removal and follow-up filtering to the requested target", async (t) => {
    const { turn } = await fixture(t, mode);
    for (const query of [
      "把星河插件的 alpha 模型给移除吧",
      "再过滤掉 alpha-fast 模型，其他供应商以及本插件的其他模型不受影响",
    ]) {
      const [first] = await turn(query);
      assert.equal(first.split("unaffected").length, 2, query);
    }
    assert.doesNotMatch((await turn("谢谢"))[0], hint);
  });
  test(
    mode + " starts feedback only after confirmed writes when the initial intent is unknown",
    async (t) => {
      const { turn, writes } = await fixture(t, mode);
      const steps = await turn("照上次说的继续吧", "Read", "Bash", "Write", "Bash");
      assert.deepEqual(writes, ["new"]);
      for (const before of steps.slice(0, 3)) assert.doesNotMatch(before, hint);
      assert.match(steps[3], /\baffected path/);
      assert.doesNotMatch(steps[3], /exit alone/);
      assert.equal(steps[4].split("affected path").length, 2);
      assert.match(steps[4], /exit alone/);
      assert.doesNotMatch((await turn("谢谢"))[0], hint);
    },
  );
  test(
    mode + " respects an explicit limit even if an in-memory tool reports a write",
    async (t) => {
      const { turn, writes } = await fixture(t, mode);
      const messages = await turn("先别改代码，等我确认", "Write", "Bash");
      assert.deepEqual(writes, ["new"]);
      for (const input of messages) assert.doesNotMatch(input, hint);
    },
  );
}
