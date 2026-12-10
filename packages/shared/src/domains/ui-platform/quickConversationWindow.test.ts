import assert from "node:assert/strict";
import test from "node:test";
import {
  quickConversationWindowControlSchema,
  quickConversationTargetSchema,
} from "./quickConversationWindow.js";

const id = "f19cba07-9d8e-4927-8451-876055f46c49";
const targetId = "28e84e63-97a7-489f-8576-a554c79d51fd";

test("宠物命中范围限定角色、有限坐标与矩形数量，空范围允许暂停命中", () => {
  const input = {
    id,
    targetId,
    kind: "pet",
    action: "input-regions",
    regions: [{ x: 8, y: 12, width: 100, height: 40 }],
    pointerInside: true,
  };
  assert.equal(quickConversationWindowControlSchema.safeParse(input).success, true);
  assert.equal(
    quickConversationWindowControlSchema.safeParse({ ...input, regions: [] }).success,
    true,
  );
  for (const patch of [
    { kind: "chat" },
    { targetId: undefined },
    { pointerInside: undefined },
    { regions: [{ x: -1, y: 0, width: 1, height: 1 }] },
    { regions: [{ x: 0, y: Infinity, width: 1, height: 1 }] },
    { regions: [{ x: 0, y: 0, width: 0, height: 1 }] },
    { regions: Array.from({ length: 257 }, () => input.regions[0]) },
    { workspacePath: "/unexpected" },
  ])
    assert.equal(
      quickConversationWindowControlSchema.safeParse({ ...input, ...patch }).success,
      false,
    );
});

test("宠物移动与菜单只允许 pet 角色和有界坐标", () => {
  assert.equal(
    quickConversationWindowControlSchema.safeParse({
      id,
      targetId,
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
      targetId,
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
      targetId,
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
    quickConversationTargetSchema.safeParse({ id: targetId, available: true, petWindowId: id })
      .success,
    true,
  );
  assert.equal(
    quickConversationTargetSchema.safeParse({ id, available: true, petWindowId: "other" }).success,
    false,
  );
  assert.equal(
    quickConversationTargetSchema.safeParse({ id, available: true, workspacePath: "/secret" })
      .success,
    false,
  );
});
