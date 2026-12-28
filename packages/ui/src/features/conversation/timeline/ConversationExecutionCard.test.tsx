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
