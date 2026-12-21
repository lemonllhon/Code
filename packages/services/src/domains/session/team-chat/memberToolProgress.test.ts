import assert from "node:assert/strict";
import test from "node:test";
import type { LCodeSessionStateSnapshot } from "@lcode/shared";
import {
  collectAssistantOutput,
  extractLiveTurnProgress,
} from "./adapters/sessionSnapshotHelpers.js";

function snapshot(parts: unknown[], activeToolCalls: unknown[] = []) {
  return {
    projection: { activeToolCalls },
    messages: [
      { info: { role: "assistant" }, parts: [tool("earlier", "Read", { file_path: "old" })] },
      { info: { role: "assistant" }, parts },
    ],
  } as unknown as LCodeSessionStateSnapshot;
}

function tool(callId: string, name: string, input: unknown, status = "completed") {
  return {
    type: "tool",
    tool: name,
    callId,
    state: { status, input, title: "hidden title", output: "hidden output", error: "hidden error" },
  };
}

test("本轮短工具全部在两次轮询间完成时，无正文也保留最近 12 条和总次数", () => {
  const current = snapshot([
    ...Array.from({ length: 14 }, (_, i) =>
      tool(String(i), "Read", { file_path: `C:\\private\\file-${i}.ts` }),
    ),
    tool("14", "Edit", { file_path: "/private/入口.ts", new_string: "hidden" }, "error"),
    { type: "reasoning", text: "hidden reasoning" },
  ]);
  const live = extractLiveTurnProgress(current, 1, 0);
  assert.equal(live.toolCount, 15);
  assert.equal(live.text, "");
  assert.deepEqual(live.activeTools, []);
  assert.equal(live.recentTools?.length, 12);
  assert.deepEqual(live.recentTools?.[0], {
    tool: "Read",
    status: "completed",
    target: "file-3.ts",
  });
  assert.deepEqual(live.recentTools?.at(-1), { tool: "Edit", status: "error", target: "入口.ts" });
  const { toolSummary } = collectAssistantOutput(current.messages, 1, 0, true);
  assert.equal(toolSummary?.toolCount, 15);
  assert.equal(toolSummary?.details.length, 12);
  assert.equal(toolSummary?.details[0], "Read file-3.ts (completed)");
  assert.equal(toolSummary?.details.at(-1), "Edit 入口.ts (error)");
  assert.doesNotMatch(JSON.stringify({ live, toolSummary }), /private|hidden|old/u);
});

test("消息与投影按调用 ID 合并，保留同名并行调用，已落盘终态不回退", () => {
  const current = snapshot(
    [tool("a", "Read", { file_path: "a.ts" }), tool("b", "Read", { file_path: "b.ts" }, "pending")],
    [
      { toolCallId: "a", toolName: "Read", status: "running" },
      { toolCallId: "b", toolName: "Read", status: "running" },
      { toolCallId: "c", toolName: "Read", status: "pending" },
      { toolCallId: "d", toolName: "Bash", status: "denied" },
      { toolCallId: "e", toolName: "Grep", status: "failed" },
    ],
  );
  const live = extractLiveTurnProgress(current, 1, 0);
  assert.equal(live.toolCount, 5);
  assert.deepEqual(live.activeTools, ["Read"]);
  assert.deepEqual(live.recentTools, [
    { tool: "Read", status: "completed", target: "a.ts" },
    { tool: "Read", status: "running", target: "b.ts" },
    { tool: "Read", status: "pending" },
    { tool: "Bash", status: "error" },
    { tool: "Grep", status: "error" },
  ]);
});

test("工具正常返回但结果明确报错时，实时和完成摘要均标为失败", () => {
  const command = tool("command", "Bash", {});
  const current = snapshot(
    [
      {
        ...command,
        state: { ...command.state, metadata: { modelResult: { isError: true } } },
      },
    ],
    [{ toolCallId: "command", toolName: "Bash", status: "completed" }],
  );
  const live = extractLiveTurnProgress(current, 1, 0);
  assert.deepEqual(live.recentTools, [{ tool: "Bash", status: "error" }]);
  const { toolSummary } = collectAssistantOutput(current.messages, 1, 0, false);
  assert.deepEqual(toolSummary?.details, ["Bash (error)"]);
});

test("文件末段和动态工具名中的明显凭据不得进入进度或完成摘要", () => {
  const marker = "sk-" + "x".repeat(28);
  const current = snapshot([
    tool("a", "Read", { file_path: "/docs/" + marker }, "error"),
    tool("b", marker, {}, "running"),
  ]);
  const live = extractLiveTurnProgress(current, 1, 0);
  const { toolSummary } = collectAssistantOutput(current.messages, 1, 0, false);
  assert.equal(live.toolCount, 2);
  assert.equal(live.recentTools?.[0]?.target, undefined);
  assert.ok(!JSON.stringify({ live, toolSummary }).includes(marker));
});

test("仅允许文件工具的安全末段，拒绝命令、搜索表达式、网址和原始内容", () => {
  const current = snapshot([
    tool("1", "Bash", { command: "hidden", path: "hidden", file_path: "hidden" }),
    tool("2", "Grep", { pattern: "hidden", path: "/private/src/" }),
    tool("3", "Glob", { pattern: "hidden" }),
    tool("4", "WebFetch", { url: "https://example.invalid/hidden", path: "hidden" }),
    tool("5", "Read", { file_path: "https://example.invalid/hidden" }),
    tool("6", "Read", { file_path: "bad\nhidden" }),
    tool("7", "Write", { file_path: "/private/" + "a".repeat(150), content: "hidden" }),
    tool("8", "m".repeat(200), { file_path: "/private/hidden" }, "running"),
  ]);
  const live = extractLiveTurnProgress(current, 1, 0);
  assert.equal(live.recentTools?.[1]?.target, "src");
  assert.ok(
    live.recentTools?.every(
      (entry) => entry.tool.length <= 120 && (entry.target?.length ?? 0) <= 120,
    ),
  );
  assert.equal(live.activeTools[0]?.length, 120);
  const { toolSummary } = collectAssistantOutput(current.messages, 1, 0, false);
  assert.doesNotMatch(JSON.stringify({ live, toolSummary }), /private|hidden|https/u);
});
