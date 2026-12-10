import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/*
 * Chromium 121+ 一旦在元素上声明非 auto 的 scrollbar-color / scrollbar-width，
 * 就会整体禁用 ::-webkit-scrollbar 伪元素并退回 Windows 经典 15px 带箭头滚动条。
 * 本测试锁住 styles.css 的跨引擎滚动条隔离、细圆角无箭头样式与浮层卡片悬停显现规则。
 */
test("全局滚动条样式隔离标准属性回退，并在 base 层启用 8px 无箭头细胶囊与浮层卡片悬停显现", async () => {
  const styles = await readFile(new URL("./base.css", import.meta.url), "utf8");

  // 1. 标准 scrollbar-color / scrollbar-width 回退必须仅包裹在 @supports not selector(::-webkit-scrollbar) 内
  const supportsMarker = "@supports not selector(::-webkit-scrollbar)";
  const baseSupportsIdx = styles.indexOf(supportsMarker);
  assert.ok(baseSupportsIdx >= 0, "标准 scrollbar-width/scrollbar-color 必须用 @supports 隔离");
  const baseBlockStart = styles.lastIndexOf("@layer base {", baseSupportsIdx);
  assert.ok(baseBlockStart >= 0, "全局滚动条规则必须位于 @layer base 内");
  const componentsBlockStart = styles.indexOf("@layer components {", baseSupportsIdx);
  assert.ok(
    componentsBlockStart > baseSupportsIdx,
    "浮层卡片滚动条规则应位于 @layer components 内",
  );

  const baseScrollbarSection = styles.slice(baseBlockStart, componentsBlockStart);
  assert.match(baseScrollbarSection, /\*::-webkit-scrollbar\s*\{\s*width:\s*8px;\s*height:\s*8px;/);
  assert.match(
    baseScrollbarSection,
    /\*::-webkit-scrollbar-button\s*\{[\s\S]*?display:\s*none;/,
    "必须显式隐藏 Windows 经典滚动条上下箭头",
  );
  assert.match(
    baseScrollbarSection,
    /\*::-webkit-scrollbar-thumb\s*\{[\s\S]*?border-radius:\s*9999px;[\s\S]*?background-color:\s*color-mix\([\s\S]*?var\(--color-foreground\)/,
    "滑块应使用基于语义前景色 --color-foreground 的 background-color 圆角胶囊（避免 background 简写覆盖 background-clip）",
  );
  assert.match(baseScrollbarSection, /\*::-webkit-scrollbar-thumb:hover\s*\{/);
  assert.match(baseScrollbarSection, /\*::-webkit-scrollbar-thumb:active\s*\{/);

  // 2. 浮层状态卡片专用滚动条：6px 细轨、自定义属性驱动常态透明与 hover/focus-within 显现、触屏兜底与圆角安全内缩
  const utilitiesIdx = styles.indexOf("@layer utilities {", componentsBlockStart);
  const componentSection = styles.slice(componentsBlockStart, utilitiesIdx);
  assert.match(componentSection, /\.lcode-panel-scroll::-webkit-scrollbar\s*\{\s*width:\s*6px;/);
  assert.match(
    componentSection,
    /\.lcode-panel-scroll\s*\{\s*--lcode-panel-scrollbar-thumb:\s*transparent;/,
  );
  assert.match(
    componentSection,
    /\.lcode-panel-scroll:hover,\s*\.lcode-panel-scroll:focus-within\s*\{\s*--lcode-panel-scrollbar-thumb:/,
    "应通过容器自定义属性驱动悬停显隐，避免 Chromium 忽略 :hover::-webkit-scrollbar-thumb 重绘",
  );
  assert.match(
    componentSection,
    /\.lcode-panel-scroll::-webkit-scrollbar-thumb\s*\{[\s\S]*?background-color:\s*var\(--lcode-panel-scrollbar-thumb\);/,
  );
  assert.match(
    componentSection,
    /\.lcode-panel-scroll-card::-webkit-scrollbar-track\s*\{\s*margin-block:\s*10px;/,
  );
  assert.match(componentSection, /@media\s*\(hover:\s*none\)/);
});

async function collectUiComponentSources(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectUiComponentSources(fullPath)));
    } else if (
      (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) &&
      !entry.name.includes(".test.")
    ) {
      files.push(fullPath);
    }
  }
  return files;
}

test("组件源码禁止直接声明 [scrollbar-width:thin] 或 scrollbar-color，避免 Chromium 回退白底箭头滚动条", async () => {
  const uiSrcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const files = await collectUiComponentSources(uiSrcDir);
  const offenders: string[] = [];

  for (const file of files) {
    const content = await readFile(file, "utf8");
    if (/\[scrollbar-width:thin\]|\bscrollbar-width\s*:\s*thin\b/i.test(content)) {
      offenders.push(path.relative(uiSrcDir, file));
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `组件中不得声明 scrollbar-width: thin（会禁用 ::-webkit-scrollbar）：${offenders.join(", ")}`,
  );
});
