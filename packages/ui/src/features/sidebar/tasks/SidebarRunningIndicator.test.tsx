import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SidebarRunningIndicator } from "./SidebarRunningIndicator.js";

test("SidebarRunningIndicator 渲染双星轻脉图标并在 live 态挂载失焦豁免标记", () => {
  const defaultHtml = renderToStaticMarkup(<SidebarRunningIndicator />);
  assert.match(defaultHtml, /data-running-indicator="true"/u);
  assert.match(defaultHtml, /data-lcode-live-execution="true"/u);
  assert.match(defaultHtml, /sidebar-running-spark-main/u);
  assert.match(defaultHtml, /sidebar-running-spark-sub/u);
  assert.match(defaultHtml, /\btext-warning\b/u);
  assert.match(defaultHtml, /\bsize-4\b/u);
  assert.doesNotMatch(defaultHtml, /\banimate-spin\b/u);

  const compactStaticHtml = renderToStaticMarkup(
    <SidebarRunningIndicator size="sm" live={false} />,
  );
  assert.match(compactStaticHtml, /\bsize-3\.5\b/u);
  assert.doesNotMatch(compactStaticHtml, /data-lcode-live-execution/u);
});
