import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const uiSrcDir = resolve(import.meta.dirname, "..");

test("ComposerModelSparks CSS 关键帧不含自定义属性，确保 GPU 合成器加速且空闲态无容器滤镜", () => {
  const css = readFileSync(resolve(uiSrcDir, "prompt-editor/composerModelEmphasis.css"), "utf8");
  const keyframeMatch = css.match(/@keyframes\s+composer-spark-rise\s*\{([\s\S]*?)\n\}/u);
  assert.ok(keyframeMatch, "应存在 @keyframes composer-spark-rise");
  assert.doesNotMatch(
    keyframeMatch[1]!,
    /var\(--/u,
    "@keyframes 内引用 CSS 变量会阻止 Chromium 合成器线程加速",
  );
  assert.match(css, /\.composer-model-sparks\s*\{[^}]*contain:\s*strict;/u);
  assert.doesNotMatch(css, /\.composer-model-sparks\s*\{[^}]*filter:/u);
  assert.match(
    css,
    /\.composer-model-sparks\[data-boosting="true"\]\s*\{[^}]*filter:\s*brightness\(/u,
  );
  assert.match(css, /\.composer-model-spark\s*\{[^}]*will-change:\s*transform,\s*opacity;/u);
});

test("品牌徽标光环避免 mask-composite: exclude 并提升合成层，隐藏工作台暂停 CSS 动画", () => {
  const css = readFileSync(resolve(uiSrcDir, "styles.css"), "utf8");
  const haloBlock = css.match(/\.lcode-brand-avatar-halo\s*\{([^}]*)\}/u);
  assert.ok(haloBlock, "应存在 .lcode-brand-avatar-halo");
  assert.doesNotMatch(haloBlock[1]!, /mask-composite:\s*exclude/u);
  assert.match(haloBlock[1]!, /contain:\s*strict/u);
  assert.match(haloBlock[1]!, /mask-image:\s*radial-gradient\(/u);

  const haloBefore = css.match(/\.lcode-brand-avatar-halo::before\s*\{([^}]*)\}/u);
  assert.ok(haloBefore, "应存在 .lcode-brand-avatar-halo::before");
  assert.match(haloBefore[1]!, /will-change:\s*transform/u);

  assert.match(
    css,
    /\[data-root-workspace-surface="inert"\]\s*\*[\s\S]*?animation-play-state:\s*paused\s*!important;/u,
  );
});

test("工作流头像摆动关键帧不含自定义属性，避免高刷屏活跃任务退化为主线程 RecalcStyle", () => {
  const css = readFileSync(resolve(uiSrcDir, "styles.css"), "utf8");
  for (const name of [
    "wf-sprout-sway-pending",
    "wf-sprout-sway-running",
    "wf-sprout-sway-failed",
  ]) {
    const match = css.match(new RegExp(`@keyframes\\s+${name}\\s*\\{([\\s\\S]*?)\\n\\}`, "u"));
    assert.ok(match, `应存在 @keyframes ${name}`);
    assert.doesNotMatch(match[1]!, /var\(--/u, `@keyframes ${name} 不应引用 CSS 变量`);
  }
});
