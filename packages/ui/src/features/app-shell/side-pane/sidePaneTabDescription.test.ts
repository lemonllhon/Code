import assert from "node:assert/strict";
import test from "node:test";
import { getSidePaneTabDescription } from "./sidePaneTabDescription.js";
import { resolveSidePaneTabsOverflow } from "./sidePaneLayout.js";
import type { WorkspaceSidePaneTab } from "@/features/app-shell/model/workspaceSidePane.js";

test("来源使用计划摘要、完整文件路径与会话作用域，不把 identity 当作路径", () => {
  const plan = {
    id: "plan:one",
    type: "plan-detail",
    workspaceKey: "remote-identity",
    workspacePath: "/project",
    parentSessionId: "parent-fixture",
    toolCallId: "plan-one",
    markdown: "# Plan one\n\nDetails",
    planFilePath: "/project/plans/one.md",
  } satisfies WorkspaceSidePaneTab;
  assert.equal(getSidePaneTabDescription(plan), "Plan one · /project/plans/one.md");
  assert.equal(getSidePaneTabDescription({ ...plan, markdown: "", planFilePath: undefined }), "");
  assert.equal(
    getSidePaneTabDescription({
      id: "file",
      type: "code-viewer",
      sourceKey: "file",
      source: {
        type: "text",
        title: "same.txt",
        path: "C:\\project\\src\\same.txt",
        content: "",
        language: "typescript",
      },
    }),
    "C:\\project\\src\\same.txt",
  );
  assert.equal(
    getSidePaneTabDescription({
      id: "side",
      type: "selection-side-chat",
      workspaceKey: "remote-identity",
      workspacePath: "/project",
      parentSessionId: "parent-fixture",
      childSessionId: "child-fixture",
      ordinal: 1,
    }),
    "/project · parent-fixture",
  );
  assert.equal(getSidePaneTabDescription({ id: "git", type: "git" }), "");
});

test("溢出预算包含当前项优先宽度，新增按钮移出前后判定稳定", () => {
  const measure = (viewportWidth: number, addButtonInside: boolean) =>
    resolveSidePaneTabsOverflow({
      addButtonInside,
      addButtonWidth: 28,
      tabCount: 3,
      viewportWidth,
    });
  // 120 + 60 * 2 + 4 * 2 + 4 + 28 = 280；允许 1px 取整误差。
  assert.equal(measure(280, true), false);
  assert.equal(measure(278, true), true);
  assert.equal(measure(252, false), false);
  assert.equal(measure(250, false), true);
  assert.equal(
    resolveSidePaneTabsOverflow({
      addButtonInside: true,
      addButtonWidth: 0,
      tabCount: 0,
      viewportWidth: 0,
    }),
    false,
  );
});
