import assert from "node:assert/strict";
import test from "node:test";
import {
  getConversationStatusPanelOffsetClassName,
  hasVisibleConversationStatusPanel,
  shouldUseConversationStatusPanelInlineLayout,
} from "./conversationLayout.js";

test("干净 Git 仓库与仅剩历史记录的会话也纳入状态面板让位判定，避免异步数据触发 -168px 跳动", () => {
  assert.equal(
    hasVisibleConversationStatusPanel({
      hasModelContent: false,
      canRenderGit: true,
      canRenderEndedWorkflows: false,
      canRenderEndedAgents: false,
    }),
    true,
  );
  assert.equal(
    hasVisibleConversationStatusPanel({
      hasModelContent: false,
      canRenderGit: false,
      canRenderEndedWorkflows: true,
      canRenderEndedAgents: false,
    }),
    true,
  );
  assert.equal(
    hasVisibleConversationStatusPanel({
      hasModelContent: false,
      canRenderGit: false,
      canRenderEndedWorkflows: false,
      canRenderEndedAgents: true,
    }),
    true,
  );
  assert.equal(
    hasVisibleConversationStatusPanel({
      hasModelContent: false,
      canRenderGit: false,
      canRenderEndedWorkflows: false,
      canRenderEndedAgents: false,
    }),
    false,
  );

  assert.equal(
    shouldUseConversationStatusPanelInlineLayout({ hasContent: true, variant: "auto" }),
    true,
  );
  assert.equal(
    shouldUseConversationStatusPanelInlineLayout({ hasContent: true, variant: "mini" }),
    false,
  );
  assert.equal(getConversationStatusPanelOffsetClassName("none"), undefined);
  assert.match(getConversationStatusPanelOffsetClassName("auto") ?? "", /-translate-x-42/);
});
