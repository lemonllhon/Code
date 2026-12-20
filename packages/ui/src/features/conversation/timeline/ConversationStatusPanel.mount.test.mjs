import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./ConversationStatusPanel.tsx", import.meta.url), "utf8");

test("mini 和环境区块收起时仍挂载自动提交弹窗控制器", () => {
  // 交互回归约束：GitActionMenu 持有自动打开 useEffect；隐藏入口不能卸载组件。
  assert.equal(
    /<CollapsibleContent forceMount=\{section === "environment" \? true : undefined\}>/u.test(
      source,
    ),
    true,
  );
  const contentStart = source.indexOf("{/* 修复依据：GitActionMenu 持有自动草稿消费");
  assert.notEqual(contentStart, -1);
  const panelContent = source.slice(
    contentStart,
    source.indexOf("<GitStatusSection", contentStart),
  );
  assert.equal(/variant !== "mini"\s*\?/u.test(panelContent), false);
  assert.equal(/variant === "mini"\s*\?\s*"hidden"/u.test(panelContent), true);
});

test("无摘要或无行级统计时也挂载 Git 自动弹窗控制器", () => {
  // 交互回归约束：空文件或二进制文件可能是脏文件，但 added/removed 都是零。
  assert.match(source, /const canMountGit = Boolean\(onRefreshGit\)/u);
  assert.match(source, /\{canMountGit \? \(\s*<GitStatusSection/u);
  assert.match(
    source,
    /const canRenderGit = Boolean\(\s*gitSummary\?\.isGitAvailable && gitSummary\.isRepository && canMountGit,?\s*\)/u,
  );
  assert.doesNotMatch(source, /<div className=\{cn\(!model\.git && "hidden"\)\}>/u);
  assert.match(
    source,
    /if \(!model\.hasContent && !canRenderEndedWorkflows && !canRenderEndedAgents && !canMountGit\) \{/u,
  );
});

test("干净仓库 mini 胶囊仍有可展开的发布入口", () => {
  const summary = source.slice(
    source.indexOf("function StatusSummaryRow("),
    source.indexOf("function ConversationStatusPanelImpl("),
  );
  assert.equal(summary.includes("canRenderGit ? ("), true);
  // 标题跟随实际执行绑定，文案由浏览器回归验证；这里仅约束入口仍然挂载。
  assert.equal(source.includes("canRenderGit={canRenderGit}"), true);
});

test("Git 图谱与源目录分支切换沿用当前执行目标的 Host 身份", async () => {
  const checkout = await readFile(
    new URL("./ConversationGitCheckout.tsx", import.meta.url),
    "utf8",
  );
  const row = source.match(/<ConversationGitCheckout\b[\s\S]*?\/>/u)?.[0] ?? "";
  const switcher = checkout.match(/<GitBranchSwitcher\b[\s\S]*?\/>/u)?.[0] ?? "";
  const graph = checkout.match(/<GitGraphDialog\b[\s\S]*?\/>/u)?.[0] ?? "";
  for (const component of [row, switcher, graph]) {
    assert.match(component, /workspacePath=\{workspacePath\}/u);
    assert.match(component, /workspaceIdentity=\{workspaceIdentity\}/u);
    assert.match(component, /workspaceRemoteSessionId=\{workspaceRemoteSessionId\}/u);
  }
  assert.match(switcher, /onBranchSwitched=\{branchSwitch\.onSwitched\}/u);
  assert.doesNotMatch(source, /<GitBranchSwitcher\b/u);
});

test("workflow 次级摘要复用父投影与已有详情、停止入口", async () => {
  const section = source.slice(
    source.indexOf("function WorkflowStatusSection("),
    source.indexOf("function SubagentStatusSection("),
  );
  assert.match(
    section,
    /workflowActivitySummaryText\(run\.activitySummary, intl\.formatMessage\)/u,
  );
  assert.match(section, /data-testid="workflow-status-activity"/u);
  assert.match(section, /data-workflow-run-details-trigger="true"/u);
  assert.match(section, /<RunningWorkCancelButton/u);
  assert.doesNotMatch(section, /useConversationProjection|useChildSession|workflow-activity-open/u);
  const session = await readFile(new URL("./SessionPane.tsx", import.meta.url), "utf8");
  const props = session.slice(session.indexOf("<ConversationStatusPanel"));
  assert.match(props, /workflowDisplay=\{workflowDisplay\}/u);
  assert.match(
    session,
    /workflowProjectionDisplay\(\{ status: state\.status, syncing: state\.syncing \}\)/u,
  );
});

test("运行中智能体行采用两行紧凑布局、纯时长简写、供应商/模型显示名解析并保留完整 aria-label", async () => {
  const section = source.slice(
    source.indexOf("function SubagentStatusSection("),
    source.indexOf("function EndedDirectoryRow("),
  );
  assert.match(section, /formatCompactElapsedDuration\(/u);
  assert.match(section, /formatCanonicalSubagentModelDisplay\(/u);
  assert.match(section, /aria-label=\{fullElapsed\}/u);
  assert.match(section, /data-testid="running-subagent-elapsed"/u);
  assert.match(section, /<RunningWorkCancelButton/u);
  const session = await readFile(new URL("./SessionPane.tsx", import.meta.url), "utf8");
  const props = session.slice(session.indexOf("<ConversationStatusPanel"));
  assert.match(props, /modelSelectionView=\{modelCatalogView\}/u);
});

test("宽屏状态面板自适应会话容器高度且顶部控制栏与滚动内容隔离", () => {
  const impl = source.slice(source.indexOf("function ConversationStatusPanelImpl("));
  assert.match(impl, /@min-\[1280px\]\/conversation:bottom-0/u);
  assert.match(impl, /@min-\[1280px\]\/conversation:items-start/u);
  assert.match(impl, /@min-\[1280px\]\/conversation:pb-4/u);
  assert.match(impl, /@min-\[1280px\]\/conversation:max-h-full/u);
  assert.match(impl, /max-h-\[min\(64dvh,32rem\)\]/u);
  const chromeStart = impl.indexOf('data-status-panel-chrome="true"');
  const scrollStart = impl.indexOf("lcode-panel-scroll lcode-panel-scroll-card");
  assert.ok(chromeStart !== -1 && scrollStart !== -1 && chromeStart < scrollStart);
  const chromeBlock = impl.slice(chromeStart, scrollStart);
  assert.doesNotMatch(chromeBlock, /\babsolute\b/u);
  assert.match(chromeBlock, /\bshrink-0\b/u);
});

test("编排状态分区按 turnId 隔离、补齐后续分割线，并在智能体折叠态展示已结束计数", () => {
  assert.match(
    source,
    /<ConversationOrchestrationStatusSection\s+key=\{orchestrationProgress\.turnId\}/u,
  );
  const subagentSection = source.slice(
    source.indexOf("function SubagentStatusSection("),
    source.indexOf("function EndedDirectoryRow("),
  );
  assert.match(subagentSection, /data-testid="status-panel-ended-agents-summary"/u);
  assert.match(subagentSection, /!isOpen && endedSubagentCount > 0/u);
  const trailingSections = source.slice(source.indexOf("<ConversationOrchestrationStatusSection"));
  assert.equal(
    (trailingSections.match(/canRenderOrchestration \|\|/gu) ?? []).length >= 3,
    true,
    "工作流/智能体/终端分区必须将 canRenderOrchestration 纳入顶部分割线判定",
  );
});
