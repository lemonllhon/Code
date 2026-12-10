import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorktreeBinding } from "@lcode/services";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { WorktreePreparationCard } from "./WorktreePreparationCard.js";

function makeBinding(overrides: Partial<WorktreeBinding> = {}): WorktreeBinding {
  return {
    bindingId: "binding-1",
    originalWorkspacePath: "/repo/app",
    checkoutPath: "/repo/.worktrees/task-1",
    branchName: "lcode/task-1",
    status: "ready",
    preparation: {
      stage: "ready",
      environmentSource: "none",
      log: "created",
      logTruncated: false,
      cancelRequested: false,
    },
    ...overrides,
  } as WorktreeBinding;
}

test("就绪态工作树横幅采用柔和表面样式、将精简摘要内联到标题后并省略空白操作栏", () => {
  const html = renderToStaticMarkup(
    <LCodeIntlProvider resolvedLocale="zh-CN">
      <WorktreePreparationCard binding={makeBinding()} />
    </LCodeIntlProvider>,
  );

  const visibleZh = html.replace(/<[^>]+>/gu, " ");
  assert.match(html, /bg-surface\/55/);
  assert.match(html, />已创建工作树</);
  assert.match(html, /data-testid="worktree-preparation-ready-summary"/);
  assert.match(html, />目录已就绪，依赖将按需处理</);
  assert.match(html, />更多详情</);
  // 默认折叠态不再在标题下方占两行显示冗长描述（仅保留 title 悬浮提示），也不渲染空白操作按钮栏
  assert.doesNotMatch(visibleZh, /任务检查与合并前验证分别进行/);
  assert.doesNotMatch(visibleZh, /未识别到依赖准备规则/);
  assert.doesNotMatch(html, /justify-end gap-1/);
});

test("普通就绪态与英文文案展示简洁内联摘要，准备中态继续直接展示工具来源标注", () => {
  const readyEn = renderToStaticMarkup(
    <LCodeIntlProvider resolvedLocale="en-US">
      <WorktreePreparationCard
        binding={makeBinding({
          preparation: {
            stage: "ready",
            environmentSource: "detected",
            log: "",
            logTruncated: false,
            cancelRequested: false,
          },
        })}
      />
    </LCodeIntlProvider>,
  );
  const visibleEn = readyEn.replace(/<[^>]+>/gu, " ");
  assert.match(readyEn, />Worktree created</);
  assert.match(readyEn, />Directory ready</);
  assert.doesNotMatch(visibleEn, /Task checks and merge validation run separately/);

  const preparingZh = renderToStaticMarkup(
    <LCodeIntlProvider resolvedLocale="zh-CN">
      <WorktreePreparationCard
        binding={makeBinding({
          status: "preparing",
          preparation: {
            stage: "environment",
            activeStep: "environment",
            runtimeStage: "installingTools",
            toolSource: "project-declaration",
            environmentSource: "detected",
            log: "",
            logTruncated: false,
            cancelRequested: false,
          },
        })}
      />
    </LCodeIntlProvider>,
  );
  assert.match(preparingZh, /工具版本来自项目声明。/);
  assert.doesNotMatch(preparingZh, /data-testid="worktree-preparation-ready-summary"/);
});
