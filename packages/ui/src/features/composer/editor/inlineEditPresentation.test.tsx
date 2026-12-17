import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { IPlatformService } from "@lcode/shared";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { TabStoreProvider } from "@/features/app-shell/store/TabStoreProvider.js";

registerHooks({
  load(url, context, nextLoad) {
    if (/\.(?:css|svg|gif|jpe?g|png|webp)(?:\?[^/]*)?$/.test(url)) {
      return {
        format: "module",
        shortCircuit: true,
        source: "export default '';",
      };
    }
    return nextLoad(url, context);
  },
});

const { ChatPromptEditor } = await import("./ChatPromptEditor.js");

const platformStub = {} as IPlatformService;
const servicesStub = {} as never;

function renderEditor(presentation?: "default" | "prompt-bar" | "inline-edit") {
  return renderToStaticMarkup(
    <PlatformProvider platform={platformStub}>
      <ServiceProvider services={servicesStub}>
        <TabStoreProvider>
          <LCodeIntlProvider initialLocale="zh-CN">
            <TooltipProvider>
              <ChatPromptEditor
                workspacePath="/fixture/workspace"
                taskId="sess-1"
                presentation={presentation}
                enableMentionPanel={false}
                enableSlashPanel={false}
                submitLabel="发送"
                cancelLabel="取消"
                cancelTestId="edit-cancel"
                submitTestId="edit-submit"
                onSubmit={() => true}
                onCancel={() => undefined}
              />
            </TooltipProvider>
          </LCodeIntlProvider>
        </TabStoreProvider>
      </ServiceProvider>
    </PlatformProvider>,
  );
}

test("inline-edit 呈现使用紧凑卡片壳与文字取消按钮，不回退硬描边默认态", () => {
  const inlineMarkup = renderEditor("inline-edit");
  assert.match(inlineMarkup, /data-composer-presentation="inline-edit"/);
  assert.doesNotMatch(inlineMarkup, /focus-within:!border-input-border-focused/);
  const cancelButtonMatch = inlineMarkup.match(
    /<button[^>]*data-testid="edit-cancel"[^>]*>取消<\/button>/,
  );
  assert.ok(cancelButtonMatch, "inline-edit 应渲染可见文字取消按钮");
  assert.match(cancelButtonMatch[0], /composer-inline-edit-cancel/);

  // 其他入口（default）保持既有默认描边与图标取消按钮，不受影响。
  const defaultMarkup = renderEditor("default");
  assert.match(defaultMarkup, /data-composer-presentation="default"/);
  assert.match(defaultMarkup, /focus-within:!border-input-border-focused/);
  assert.doesNotMatch(defaultMarkup, /composer-inline-edit-cancel/);
  assert.match(
    defaultMarkup,
    /data-testid="edit-cancel"[\s\S]*?<span class="sr-only">取消<\/span>/,
  );
});

test("inline-edit 样式遵循自适应单行起步、悬停媒体查询与无障碍降级", () => {
  const css = readFileSync(resolve(import.meta.dirname, "promptBarSurface.css"), "utf8");
  assert.match(
    css,
    /\.chat-prompt-shell\[data-composer-presentation="inline-edit"\]\s*\{[^}]*padding:\s*0\.625rem 0\.875rem 0\.5rem;/u,
  );
  assert.match(
    css,
    /\.chat-prompt-shell\[data-composer-presentation="inline-edit"\]\s+\[data-prompt-editor-body\]\s*\{[^}]*min-height:\s*1lh;/u,
  );
  assert.match(
    css,
    /@media\s*\(hover:\s*hover\)\s*\{[\s\S]*?\.composer-inline-edit-cancel:hover:not\(:disabled\)/u,
  );
  assert.match(
    css,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\[data-composer-presentation="inline-edit"\]/u,
  );
  assert.match(
    css,
    /@media\s*\(forced-colors:\s*active\)\s*\{[\s\S]*?\[data-composer-presentation="inline-edit"\]/u,
  );
});
