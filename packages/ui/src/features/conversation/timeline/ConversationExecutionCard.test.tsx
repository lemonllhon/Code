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
const { ConversationHistoryTrigger } = await import("./ConversationHistoryTrigger.js");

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
              planSteps={[{ id: "s1", title: "核对构建记录", status: "in_progress" }]}
            />
          </Collapsible>
        </TooltipProvider>
      </LCodeIntlProvider>,
    );

  assert.match(renderCard("running"), /data-lcode-live-execution="true"/);
  assert.doesNotMatch(renderCard("completed"), /data-lcode-live-execution/);
  assert.doesNotMatch(renderCard("interrupted"), /data-lcode-live-execution/);
});
