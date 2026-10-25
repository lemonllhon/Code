import assert from "node:assert/strict";
import test from "node:test";
import {
  quickConversationWindowControlSchema,
  quickConversationTargetSchema,
} from "./quickConversationWindow.js";

const id = "f19cba07-9d8e-4927-8451-876055f46c49";

test("宠物移动与菜单只允许 pet 角色和有界坐标", () => {
  assert.equal(
    quickConversationWindowControlSchema.safeParse({
      id,
      kind: "pet",
      action: "move",
      x: -20,
      y: 60,
    }).success,
    true,
  );
  assert.equal(
    quickConversationWindowControlSchema.safeParse({ id, kind: "chat", action: "move", x: 0, y: 0 })
      .success,
    false,
  );
  assert.equal(
    quickConversationWindowControlSchema.safeParse({
      id,
      kind: "pet",
      action: "move",
      x: Infinity,
      y: 0,
    }).success,
    false,
  );
  assert.equal(
    quickConversationWindowControlSchema.safeParse({
      id,
      kind: "pet",
      action: "menu",
      locale: "zh-CN",
    }).success,
    true,
  );
});
test("原生快捷窗口命令严格校验 token、动作与置顶参数", () => {
  assert.equal(quickConversationWindowControlSchema.parse({ id, action: "show" }).kind, "chat");
  assert.equal(
    quickConversationWindowControlSchema.parse({ id, kind: "pet", action: "show" }).kind,
    "pet",
  );
  assert.equal(
    quickConversationWindowControlSchema.safeParse({ id, action: "topmost", value: false }).success,
    true,
  );
  for (const input of [
    { id: "../other", action: "show" },
    { id, action: "topmost" },
    { id, action: "show", value: true },
    { id, action: "execute", command: "x" },
    { id, action: "show", kind: "other" },
  ])
    assert.equal(quickConversationWindowControlSchema.safeParse(input).success, false);
  assert.equal(quickConversationTargetSchema.safeParse({ id, available: true }).success, true);
  assert.equal(
    quickConversationTargetSchema.safeParse({ id, available: true, workspacePath: "/secret" })
      .success,
    false,
  );
});
