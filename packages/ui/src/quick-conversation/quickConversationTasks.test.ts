import assert from "node:assert/strict";
import test from "node:test";
import type { WindowHostControllerTaskListItem } from "@lcode/services";
import {
  latestQuickConversationReply,
  quickConversationTaskStatus,
  selectQuickConversationTasks,
} from "./quickConversationTasks.js";
import type { ConversationRow } from "@lcode/shared/lcode-protocol-v4";

function task(taskId: string, patch: Partial<WindowHostControllerTaskListItem> = {}) {
  return {
    taskId,
    workspacePath: "/same",
    title: taskId,
    updatedAt: 1,
    sourceAvailability: "online",
    liveStatus: "idle",
    ...patch,
  } as WindowHostControllerTaskListItem;
}

test("快捷活动列表使用在线事实，离线历史 running 不显示运行中", () => {
  assert.equal(
    quickConversationTaskStatus(
      task("offline", {
        sourceAvailability: "offline",
        liveStatus: "running",
        status: "running",
      }),
    ),
    "offline",
  );
  assert.equal(
    quickConversationTaskStatus(task("waiting", { liveStatus: "waiting" })),
    "needsInput",
  );
  assert.equal(quickConversationTaskStatus(task("read", { liveStatus: "completed" })), "idle");
  assert.equal(
    quickConversationTaskStatus(task("unread", { liveStatus: "completed", unreadAt: 20 })),
    "ready",
  );
});

test("相同路径与 taskId 不能越过 workspace identity 或 attachment 代际", () => {
  const rows = [
    task("same"),
    task("same", { workspaceIdentity: "remote-a", remoteSessionId: "old" }),
    task("same", { workspaceIdentity: "remote-a", remoteSessionId: "new" }),
    task("same", { workspaceIdentity: "remote-b", remoteSessionId: "new" }),
  ];
  assert.deepEqual(
    selectQuickConversationTasks(rows, {
      workspacePath: "/same",
      workspaceIdentity: " remote-a ",
      remoteSessionId: "new",
    }),
    [rows[2]],
  );
  assert.deepEqual(selectQuickConversationTasks(rows, { workspacePath: "/same" }), [rows[0]]);
});

test("优先待输入、错误、未读完成、运行，排序不修改原列表", () => {
  const rows = [
    task("idle"),
    task("running", { liveStatus: "running" }),
    task("ready", { liveStatus: "completed", unreadAt: 1 }),
    task("error", { liveStatus: "error" }),
    task("waiting", { liveStatus: "waiting" }),
  ];
  assert.deepEqual(
    selectQuickConversationTasks(rows, { workspacePath: "/same" }).map((x) => x.taskId),
    ["waiting", "error", "ready", "running", "idle"],
  );
  assert.equal(rows[0]?.taskId, "idle");
});

test("回复预览仅使用助手正文，跳过思考与工具，并在新问题后清空旧预览", () => {
  const rows = [
    { kind: "assistantText", text: "上一轮" },
    { kind: "userInput", text: "问题" },
    { kind: "assistantText", text: "当前回复" },
    { kind: "reasoning", text: "内部思考" },
  ] as ConversationRow[];
  assert.equal(latestQuickConversationReply(rows), "当前回复");
  assert.equal(
    latestQuickConversationReply([...rows, { kind: "userInput" } as ConversationRow]),
    "",
  );
  assert.equal(
    latestQuickConversationReply([
      { kind: "assistantText", text: "x".repeat(7000) } as ConversationRow,
    ]).length,
    6001,
  );
});
