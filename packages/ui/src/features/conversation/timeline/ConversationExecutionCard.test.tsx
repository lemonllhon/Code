import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

// Node 源码单测不经过 Vite，静态 SVG/图片资源等价为 URL 模块。
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) {
      return { format: "module", shortCircuit: true, source: "export {};" };
    }
    if (url.endsWith(".svg") || url.endsWith(".png")) {
      return {
        format: "module",
        shortCircuit: true,
        source: `export default ${JSON.stringify(url)};`,
      };
    }
    return nextLoad(url, context);
  },
});

const { Collapsible } = await import("@/components/ui/collapsible.js");
const { TooltipProvider } = await import("@/components/ui/tooltip.js");
const { DEFAULT_CODE_PREVIEW_SETTINGS } =
  await import("@/features/preview/model/codePreviewSettings.js");
const { LCodeIntlProvider } = await import("@/shared/i18n/IntlProvider.js");
const { ConversationExecutionCard } = await import("./ConversationExecutionCard.js");
const { resolveCardHeaderFit } = await import("./conversationCardHeaderFit.js");
const { ConversationHistoryTrigger, AssistantHistoryStatus } =
  await import("./ConversationHistoryTrigger.js");

test("settled checklist is independently expandable with or without tool history", () => {
  const render = (open: boolean, reviewing = false, count = 3) =>
    renderToStaticMarkup(
      <LCodeIntlProvider initialLocale="zh-CN">
        <ConversationExecutionCard
          state="completed"
          open={open}
          reviewing={reviewing}
          header={null}
          expandedContent="工具记录"
          context={{
            workspacePath: "/repo",
            theme: "light",
            codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
          }}
          planSteps={Array.from({ length: count }, (_, i) => ({
            id: String(i),
            title: `已核对第 ${i + 1} 项`,
            status: "completed" as const,
          }))}
        />
      </LCodeIntlProvider>,
    );
  for (const open of [false, true]) {
    const html = render(open);
    assert.match(html, /<button[^>]*data-testid="conversation-work-card-settled-todo-summary"/);
    assert.match(html, /aria-expanded="false"/);
    assert.match(html, /待办 3\/3/);
    assert.doesNotMatch(html, /已核对第/);
    assert.equal(html.includes("工具记录"), open);
  }
  assert.doesNotMatch(render(false, true), /settled-todo-summary/);
  assert.doesNotMatch(render(false, false, 0), /settled-todo-summary/);
});

test("L14: ConversationExecutionCard 仅在 running 状态挂载 data-lcode-live-execution 失焦豁免作用域", () => {
  const context = {
    workspacePath: "/repo",
    theme: "dark" as const,
    codePreviewSettings: DEFAULT_CODE_PREVIEW_SETTINGS,
  };
  const renderCard = (state: "running" | "completed" | "interrupted") =>
    renderToStaticMarkup(
      <LCodeIntlProvider initialLocale="zh-CN">
        <TooltipProvider>
          <Collapsible open={false}>
            <ConversationExecutionCard
              state={state}
              open={false}
              reviewing={false}
              header={
                <ConversationHistoryTrigger
                  label="正在执行任务"
                  overview={undefined}
                  open={false}
                  running={state === "running"}
                  interrupted={state === "interrupted"}
                  variant="card"
                />
              }
              context={context}
              planSteps={[
                { id: "s1", title: "构建", status: "completed" },
                { id: "s2", title: "核对构建记录", status: "in_progress" },
                { id: "s3", title: "归档", status: "pending" },
              ]}
            />
          </Collapsible>
        </TooltipProvider>
      </LCodeIntlProvider>,
    );

  assert.match(renderCard("running"), /data-lcode-live-execution="true"/);
  assert.doesNotMatch(renderCard("completed"), /data-lcode-live-execution/);
  assert.doesNotMatch(renderCard("interrupted"), /data-lcode-live-execution/);
  assert.match(renderCard("completed"), /待办 1\/3/);
  assert.match(renderCard("completed"), /未勾选 · 核对构建记录/);
  assert.match(
    renderCard("interrupted"),
    /<button[^>]*data-testid="conversation-work-card-settled-todo-summary"/,
  );
  assert.doesNotMatch(renderCard("completed"), /归档/);
});

test("ending a turn with unchecked todos is distinct from completion, interruption and live work", () => {
  const render = (
    state: "running" | "completed" | "interrupted",
    status?: "pending" | "in_progress" | "completed",
  ) =>
    renderToStaticMarkup(
      <LCodeIntlProvider initialLocale="zh-CN">
        <TooltipProvider>
          <Collapsible open={false}>
            <AssistantHistoryStatus
              segment={{
                key: "phase",
                workStatus: { state },
                assistantHistoryDefaultOpen: false,
                flowItems: [],
                assistantHistoryRows: [],
                assistantFollowingRows: [],
                assistantWorkRows: [],
              }}
              summary={{
                totalSteps: 1,
                completedSteps: 1,
                categories: [],
                planSteps: status ? [{ id: "last", title: "Check references", status }] : [],
              }}
              open={false}
              momentPicker={null}
            />
          </Collapsible>
        </TooltipProvider>
      </LCodeIntlProvider>,
    );
  assert.match(render("running", "in_progress"), /正在执行任务/);
  assert.match(render("interrupted", "pending"), /已停止执行/);
  assert.match(render("completed"), /已完成任务/);
  assert.match(render("completed", "completed"), /已完成任务/);
  for (const status of ["pending", "in_progress"] as const) {
    const html = render("completed", status);
    assert.match(html, /本轮已结束/);
    assert.doesNotMatch(html, /已完成任务|text-success/);
  }
});

test("L15: card header keeps moment picker as direct flex child and hides redundant tool tail on clean multi-step completion", () => {
  const renderTrigger = (options: {
    totalSteps: number;
    status?: "success" | "error" | "deferred";
    reportedExit?: { name: string; code: string; source: string };
  }) =>
    renderToStaticMarkup(
      <LCodeIntlProvider initialLocale="zh-CN">
        <TooltipProvider>
          <Collapsible open={false}>
            <ConversationHistoryTrigger
              label="已完成任务"
              overview={{
                action: "Verify local objects",
                status: options.status ?? "success",
                requiresAttention: false,
                reportedExit: options.reportedExit,
                failure: undefined,
                failureInputRejected: false,
                nonExecutionReason: options.status === "deferred" ? "todoReview" : undefined,
              }}
              open={false}
              running={false}
              variant="card"
              summary={{
                totalSteps: options.totalSteps,
                completedSteps: options.totalSteps,
                categories: [{ key: "command", count: options.totalSteps }],
                planSteps: [],
              }}
              durationLabel="8 分 13 秒"
              momentPicker={
                <div data-testid="moment-picker-stub" className="max-w-[55%]">
                  时刻
                </div>
              }
            />
          </Collapsible>
        </TooltipProvider>
      </LCodeIntlProvider>,
    );

  const cleanMultiStep = renderTrigger({ totalSteps: 32 });
  assert.doesNotMatch(cleanMultiStep, /已调用 Verify local objects/);
  assert.match(
    cleanMultiStep,
    /data-conversation-history-header[^>]*>[\s\S]*<\/button><div data-testid="moment-picker-stub"/,
  );

  const singleStep = renderTrigger({ totalSteps: 1 });
  assert.match(singleStep, /已调用 Verify local objects/);

  const multiStepWithExit = renderTrigger({
    totalSteps: 2,
    reportedExit: { name: "release-state", code: "1", source: "check" },
  });
  assert.match(multiStepWithExit, /已调用 Verify local objects/);
  // 告警按钮和时刻选择器均应作为全宽顶栏的直接子项，避免 shrink-0 容器压缩时刻按钮。
  assert.match(
    multiStepWithExit,
    /<\/button><div class="shrink-0"><button[^>]*aria-label="工作记录有异常详情"[\s\S]*<\/button><\/div><div data-testid="moment-picker-stub"/,
  );

  const deferred = renderTrigger({ totalSteps: 2, status: "deferred" });
  assert.match(deferred, /本次未执行/);
});

test("L16: card header keeps overflow-hidden single-row breakpoints and resolveCardHeaderFit hides title cleanly before truncating", () => {
  const html = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <TooltipProvider>
        <Collapsible open={false}>
          <ConversationHistoryTrigger
            label="正在执行任务"
            overview={undefined}
            open={false}
            running
            variant="card"
            summary={{
              totalSteps: 135,
              completedSteps: 135,
              categories: [
                { key: "search", count: 117 },
                { key: "command", count: 17 },
                { key: "edit", count: 1 },
              ],
              planSteps: [],
            }}
            durationLabel="17 分 47 秒"
            momentPicker={<div data-testid="moment-picker-stub">时刻</div>}
          />
        </Collapsible>
      </TooltipProvider>
    </LCodeIntlProvider>,
  );

  // 单行按钮具备 overflow-hidden，标题为首个直接子 <span>；步数仅 @lg 可见，分类仅 @2xl 可见。
  assert.match(html, /<button[^>]*data-history-open="false"[^>]*overflow-hidden/);
  assert.match(
    html,
    /<button[^>]*data-history-open="false"[^>]*><svg[\s\S]*?<\/svg><span[^>]*whitespace-nowrap[^>]*>正在执行任务<\/span>/,
  );
  assert.match(html, /@lg\/work-card:flex[^>]*>[\s\S]*data-testid="conversation-work-card-steps"/);
  assert.match(
    html,
    /@2xl\/work-card:inline-flex[^>]*>[\s\S]*data-testid="conversation-work-card-category-search"/,
  );
  assert.match(
    html,
    /data-testid="conversation-work-card-duration"[^>]*whitespace-nowrap[^>]*>[\s\S]*用时 17 分 47 秒/,
  );

  // 宽屏全部放得下
  assert.deepEqual(
    resolveCardHeaderFit({
      buttonContentWidth: 640,
      iconWidth: 16,
      chevronWidth: 16,
      durationWidth: 112,
      gapPx: 8,
      labelFullWidth: 84,
      stepsFullWidth: 82,
      categoriesFullWidth: 180,
      metaGapPx: 6,
    }),
    { hideTitle: false, hideSteps: false, hideCategories: false, hideDuration: false },
  );

  // 中等宽度：放下标题和步数，放不下分类胶囊时整组隐藏分类（避免半截裁切）
  assert.deepEqual(
    resolveCardHeaderFit({
      buttonContentWidth: 360,
      iconWidth: 16,
      chevronWidth: 16,
      durationWidth: 112,
      gapPx: 8,
      labelFullWidth: 84,
      stepsFullWidth: 82,
      categoriesFullWidth: 180,
      metaGapPx: 6,
    }),
    { hideTitle: false, hideSteps: false, hideCategories: true, hideDuration: false },
  );

  // 更窄宽度：仅够标题与用时，隐藏步数和分类
  assert.deepEqual(
    resolveCardHeaderFit({
      buttonContentWidth: 260,
      iconWidth: 16,
      chevronWidth: 16,
      durationWidth: 112,
      gapPx: 8,
      labelFullWidth: 84,
      stepsFullWidth: 82,
      categoriesFullWidth: 0,
    }),
    { hideTitle: false, hideSteps: true, hideCategories: false, hideDuration: false },
  );

  // 390px 窄屏带 ⚠️ + 时刻：标题放不下完整宽度时整段隐藏（仅留旋转图标 + 完整用时），不显示「正在…」
  assert.deepEqual(
    resolveCardHeaderFit({
      buttonContentWidth: 218,
      iconWidth: 16,
      chevronWidth: 16,
      durationWidth: 112,
      gapPx: 8,
      labelFullWidth: 84,
      stepsFullWidth: 0,
      categoriesFullWidth: 0,
    }),
    { hideTitle: true, hideSteps: true, hideCategories: true, hideDuration: false },
  );

  // 极窄态（如 320px/390px 选中长「时刻」后按钮仅剩 ~90px）：连用时也无法完整放下时隐藏用时，零溢出
  assert.deepEqual(
    resolveCardHeaderFit({
      buttonContentWidth: 96,
      iconWidth: 16,
      chevronWidth: 16,
      durationWidth: 112,
      gapPx: 8,
      labelFullWidth: 84,
      stepsFullWidth: 0,
      categoriesFullWidth: 0,
    }),
    { hideTitle: true, hideSteps: true, hideCategories: true, hideDuration: true },
  );

  // 未挂载或隐藏容器安全回退为默认展示
  assert.deepEqual(
    resolveCardHeaderFit({
      buttonContentWidth: 0,
      iconWidth: 16,
      chevronWidth: 16,
      durationWidth: 112,
      gapPx: 8,
      labelFullWidth: 84,
      stepsFullWidth: 82,
      categoriesFullWidth: 180,
    }),
    { hideTitle: false, hideSteps: false, hideCategories: false, hideDuration: false },
  );
});
