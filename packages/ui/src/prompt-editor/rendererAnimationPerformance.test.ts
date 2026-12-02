import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const uiSrcDir = resolve(import.meta.dirname, "..");

test("ComposerModelSparks CSS 关键帧不含自定义属性与重绘属性，确保 GPU 合成器加速且空闲态无容器滤镜", () => {
  const css = readFileSync(resolve(uiSrcDir, "prompt-editor/composerModelEmphasis.css"), "utf8");
  for (const name of [
    "composer-spark-rise",
    "composer-aurora-breathe",
    "composer-sheen-sweep",
    "composer-rim-spin",
  ]) {
    const keyframeMatch = css.match(
      new RegExp(`@keyframes\\s+${name}\\s*\\{([\\s\\S]*?)\\n\\}`, "u"),
    );
    assert.ok(keyframeMatch, `应存在 @keyframes ${name}`);
    assert.doesNotMatch(
      keyframeMatch[1]!,
      /var\(--/u,
      `@keyframes ${name} 内引用 CSS 变量会阻止 Chromium 合成器线程加速`,
    );
    assert.doesNotMatch(
      keyframeMatch[1]!,
      /\b(?:box-shadow|background-position|filter|clip-path)\s*:/u,
      `@keyframes ${name} 不应动画化逐帧重绘属性`,
    );
  }
  assert.doesNotMatch(css, /mask-composite:\s*exclude/u);
  assert.match(css, /\.composer-model-sparks\s*\{[^}]*contain:\s*strict;/u);
  assert.match(css, /\.composer-thought-rim\s*\{[^}]*contain:\s*strict;/u);
  assert.match(css, /\.composer-thought-aura\s*\{[^}]*contain:\s*strict;/u);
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

test("tokenUsageStatusBar、渐变加载文案与桌宠动画仅使用 GPU 合成属性且隐藏窗口暂停动画", () => {
  const tokenCss = readFileSync(resolve(uiSrcDir, "v4/composer/tokenUsageStatusBar.css"), "utf8");
  const waveMatch = tokenCss.match(/@keyframes\s+token-usage-wave\s*\{([\s\S]*?)\n\}/u);
  assert.ok(waveMatch, "应存在 @keyframes token-usage-wave");
  assert.doesNotMatch(
    waveMatch[1]!,
    /var\(--/u,
    "@keyframes token-usage-wave 不应引用 CSS 变量，避免退化为主线程每帧重算样式",
  );
  assert.match(
    tokenCss,
    /\.token-usage-statusbar\[data-active="true"\]\s+\.token-usage-activity\s*\{[^}]*scaleY\(var\(--token-usage-rate-scale/u,
  );

  const stylesCss = readFileSync(resolve(uiSrcDir, "styles.css"), "utf8");
  for (const selector of [".animated-gradient-text", ".cua-group-gradient-text"]) {
    const escaped = selector.replace(".", "\\.");
    const block = stylesCss.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "u"));
    assert.ok(block, `应存在 ${selector}`);
    assert.match(block[1]!, /lcode-active-text-pulse/u);
    assert.match(block[1]!, /will-change:\s*opacity/u);
    assert.doesNotMatch(block[1]!, /background-position/u);
  }
  assert.doesNotMatch(
    stylesCss,
    /@keyframes\s+lcode-active-text-pulse\s*\{[^}]*background-position/u,
  );
  assert.match(
    stylesCss,
    /html\[data-lcode-visibility="hidden"\]\s*\*[\s\S]*?animation-play-state:\s*paused\s*!important;/u,
  );

  const petCompanionCss = readFileSync(resolve(uiSrcDir, "pet-market/petCompanion.css"), "utf8");
  const patrolMatch = petCompanionCss.match(
    /@keyframes\s+pet-companion-patrol\s*\{([\s\S]*?)\n\}/u,
  );
  assert.ok(patrolMatch, "应存在 @keyframes pet-companion-patrol");
  assert.match(patrolMatch[1]!, /translate3d\(/u);
  assert.doesNotMatch(
    patrolMatch[1]!,
    /\bleft\s*:/u,
    "桌宠巡逻动画应使用 transform 合成位移而非触发布局重排的 left",
  );

  const petSpriteCss = readFileSync(resolve(uiSrcDir, "pet-market/petSprite.css"), "utf8");
  assert.match(
    petSpriteCss,
    /\.pet-market-sprite\[data-animated="true"\]\s*\{[^}]*will-change:\s*transform;/u,
  );
  assert.match(
    petSpriteCss,
    /\.pet-market-sprite\[data-animated="discrete"\]\s*\{[^}]*will-change:\s*transform;/u,
  );
});

test("残余无限动画均使用 GPU 合成属性，窗口失焦暂停装饰动画，爱弥斯壁纸睁眼间歇不持续空跑 rAF", () => {
  const stylesCss = readFileSync(resolve(uiSrcDir, "styles.css"), "utf8");
  for (const name of [
    "session-reference-breathe",
    "markdown-image-loading-shimmer",
    "workspace-remote-connecting-breathe",
    "wf-ws-shine",
    "wf-sprout-key",
    "wf-beat",
  ]) {
    const match = stylesCss.match(
      new RegExp(`@keyframes\\s+${name}\\s*\\{([\\s\\S]*?)\\n\\}`, "u"),
    );
    assert.ok(match, `应存在 @keyframes ${name}`);
    assert.doesNotMatch(
      match[1]!,
      /\b(?:box-shadow|background-position|background-color|fill)\s*:/u,
      `@keyframes ${name} 不应动画触发每帧重绘的样式属性`,
    );
    assert.doesNotMatch(match[1]!, /var\(--/u, `@keyframes ${name} 不应引用 CSS 变量`);
  }

  for (const selector of [
    'html[data-lcode-window-focus="blurred"] .composer-model-spark',
    'html[data-lcode-window-focus="blurred"] .composer-thought-aurora',
    'html[data-lcode-window-focus="blurred"] .composer-thought-sheen',
    'html[data-lcode-window-focus="blurred"] .composer-thought-rim-rotor',
    'html[data-lcode-window-focus="blurred"] .lcode-brand-avatar-halo::before',
    'html[data-lcode-window-focus="blurred"] .wf-agent-avatar *',
    'html[data-lcode-window-focus="blurred"] .token-usage-wave',
  ]) {
    assert.ok(stylesCss.includes(selector), `窗口失焦规则应覆盖 ${selector}`);
  }

  const aemeathPath = resolve(
    uiSrcDir,
    "../../desktop/src/renderer/src/startup/aemeathWallpaper.ts",
  );
  const aemeathSrc = readFileSync(aemeathPath, "utf8");
  assert.match(aemeathSrc, /window\.setTimeout\(/u, "睁眼间歇应通过定时器低频推进时钟");
  assert.match(aemeathSrc, /window\.addEventListener\("blur"/u, "窗口失焦应暂停爱弥斯时钟");
  assert.doesNotMatch(
    aemeathSrc,
    /windowBlurred\s*=\s*!document\.hasFocus\(\)/u,
    "初始不得按 hasFocus 拦截无焦点启动窗口",
  );
});
