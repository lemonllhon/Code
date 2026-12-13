import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

const uiSrcDir = resolve(import.meta.dirname, "../../..");
const readAllGlobalStyles = () =>
  ["styles/base.css", "styles/vendors.css", "features/workflow/workflow.css"]
    .map((p) => readFileSync(resolve(uiSrcDir, p), "utf8"))
    .join("\n");

test("ComposerModelSparks CSS 关键帧不含自定义属性与重绘属性，确保 GPU 合成器加速且空闲态无容器滤镜", () => {
  const css = readFileSync(
    resolve(uiSrcDir, "features/composer/editor/composerModelEmphasis.css"),
    "utf8",
  );
  for (const name of ["composer-spark-rise", "composer-aurora-breathe", "composer-sheen-sweep"]) {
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
  assert.doesNotMatch(css, /\.composer-thought-rim\b/u, "外圈旋转流光边框已移除，不得重新引入");
  assert.doesNotMatch(css, /@keyframes\s+composer-rim-spin\b/u);
  assert.match(css, /\.composer-model-sparks\s*\{[^}]*contain:\s*strict;/u);
  assert.match(css, /\.composer-thought-aura\s*\{[^}]*contain:\s*strict;/u);
  assert.doesNotMatch(css, /\.composer-model-sparks\s*\{[^}]*filter:/u);
  assert.match(
    css,
    /\.composer-model-sparks\[data-boosting="true"\]\s*\{[^}]*filter:\s*brightness\(/u,
  );
  assert.match(css, /\.composer-model-spark\s*\{[^}]*will-change:\s*transform,\s*opacity;/u);
});

test("品牌徽标光环避免 mask-composite: exclude 并提升合成层，隐藏工作台暂停 CSS 动画", () => {
  const css = readAllGlobalStyles();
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
  const css = readAllGlobalStyles();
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
  const tokenCss = readFileSync(
    resolve(uiSrcDir, "features/composer/core/tokenUsageStatusBar.css"),
    "utf8",
  );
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

  const stylesCss = readAllGlobalStyles();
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

  const petCompanionCss = readFileSync(
    resolve(uiSrcDir, "features/pet-market/petCompanion.css"),
    "utf8",
  );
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

  const petSpriteCss = readFileSync(resolve(uiSrcDir, "features/pet-market/petSprite.css"), "utf8");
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
  const stylesCss = readAllGlobalStyles();
  for (const name of [
    "session-reference-breathe",
    "markdown-image-loading-shimmer",
    "workspace-remote-connecting-breathe",
    "wf-ws-shine",
    "wf-sprout-key",
    "wf-beat",
    "sidebar-running-spark-breathe",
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

  const normalizedCss = stylesCss
    .replace(/\s+/gu, " ")
    .replace(/\(\s+/gu, "(")
    .replace(/\s+\)/gu, ")");
  // 装饰性与常驻非会话动画在窗口失焦时无条件暂停，保持高刷屏后台 GPU 省电
  for (const selector of [
    'html[data-lcode-window-focus="blurred"] .composer-model-spark',
    'html[data-lcode-window-focus="blurred"] .composer-thought-aurora',
    'html[data-lcode-window-focus="blurred"] .composer-thought-sheen',
    'html[data-lcode-window-focus="blurred"] .lcode-brand-avatar-halo::before',
    'html[data-lcode-window-focus="blurred"] .token-usage-wave',
    'html[data-lcode-window-focus="blurred"] .onboarding-logo-sweep > div',
  ]) {
    assert.ok(
      normalizedCss.includes(`${selector},`) || normalizedCss.includes(`${selector} {`),
      `窗口失焦规则应无条件覆盖装饰项 ${selector}`,
    );
  }
  // 通用进度指示（spin/pulse/bounce/ping、流光文字、子智能体状态灯）失焦默认暂停，
  // 但必须通过 :not(...[data-lcode-live-execution="true"]...) 豁免活跃会话任务执行区
  for (const selector of [
    'html[data-lcode-window-focus="blurred"] .wf-agent-avatar *:not([data-lcode-live-execution="true"] *)',
    'html[data-lcode-window-focus="blurred"] .sidebar-running-spark:not([data-lcode-live-execution="true"], [data-lcode-live-execution="true"] *)',
    'html[data-lcode-window-focus="blurred"] .animated-gradient-text:not([data-lcode-live-execution="true"], [data-lcode-live-execution="true"] *)',
    'html[data-lcode-window-focus="blurred"] .cua-group-gradient-text:not([data-lcode-live-execution="true"], [data-lcode-live-execution="true"] *)',
    'html[data-lcode-window-focus="blurred"] .animate-spin:not([data-lcode-live-execution="true"], [data-lcode-live-execution="true"] *)',
    'html[data-lcode-window-focus="blurred"] .animate-pulse:not([data-lcode-live-execution="true"], [data-lcode-live-execution="true"] *)',
    'html[data-lcode-window-focus="blurred"] .animate-bounce:not([data-lcode-live-execution="true"], [data-lcode-live-execution="true"] *)',
    'html[data-lcode-window-focus="blurred"] .animate-ping:not([data-lcode-live-execution="true"], [data-lcode-live-execution="true"] *)',
    'html[data-lcode-window-focus="blurred"] [class*="animate-spin"]:not([data-lcode-live-execution="true"], [data-lcode-live-execution="true"] *)',
    'html[data-lcode-window-focus="blurred"] [class*="animate-pulse"]:not([data-lcode-live-execution="true"], [data-lcode-live-execution="true"] *)',
  ]) {
    assert.ok(
      normalizedCss.includes(selector),
      `窗口失焦规则应在非活跃执行区暂停并豁免活跃任务执行区：${selector}`,
    );
  }
  assert.doesNotMatch(
    stylesCss,
    /animation-play-state:\s*running\s*!important/u,
    "活跃执行区豁免不得注入 running !important，确保最小化隐藏（hidden）/设置页遮挡（inert）/reduced-motion 自然生效",
  );
  assert.match(
    stylesCss,
    /html\[data-lcode-window-focus="blurred"\]:not\(\[data-lcode-surface="desktop-pet"\]\)\s+\.pet-companion-runner/u,
    "主窗口失焦应暂停内嵌桌宠巡逻动画且排除独立桌宠窗",
  );
  assert.doesNotMatch(
    stylesCss,
    /html\[data-lcode-window-focus="blurred"\][^{]*\.animate-(?:in|out)\b/u,
    "失焦暂停规则不得误伤一次性弹层过渡 animate-in/animate-out",
  );
  assert.match(
    stylesCss,
    /will-change:\s*auto\s*!important;/u,
    "隐藏/失焦/遮挡态应释放装饰层 will-change 合成层",
  );

  const aemeathPath = resolve(
    uiSrcDir,
    "../../desktop/src/renderer/src/startup/aemeathWallpaper.ts",
  );
  const aemeathSrc = readFileSync(aemeathPath, "utf8");
  assert.match(aemeathSrc, /window\.setTimeout\(/u, "睁眼间歇应通过定时器低频推进时钟");
  assert.match(aemeathSrc, /window\.addEventListener\("blur"/u, "窗口失焦应暂停爱弥斯时钟");
  assert.match(
    aemeathSrc,
    /document\.hasFocus\(\)/u,
    "visibilitychange 恢复可见时必须检查 document.hasFocus()，防止失焦遮挡恢复误重启",
  );
  assert.doesNotMatch(
    aemeathSrc,
    /windowBlurred\s*=\s*!document\.hasFocus\(\)/u,
    "初始不得按 hasFocus 拦截无焦点启动窗口",
  );

  const sparksSrc = readFileSync(
    resolve(uiSrcDir, "features/composer/editor/ComposerModelSparks.tsx"),
    "utf8",
  );
  assert.match(
    sparksSrc,
    /subscribeWindowVisualActivity\(/u,
    "ComposerModelSparks 应在窗口失焦或隐藏时立即取消键入 boost rAF",
  );

  const petBubbleSrc = readFileSync(
    resolve(uiSrcDir, "features/pet-market/PetTaskBubble.tsx"),
    "utf8",
  );
  assert.doesNotMatch(
    petBubbleSrc,
    /className=[^\n]*\banimate-spin\b/u,
    "独立透明桌宠运行气泡不得挂常驻 animate-spin 持续唤醒共享 GPU 合成",
  );
  assert.match(petBubbleSrc, /pet-task-spinner/u);

  const desktopPetCss = readFileSync(
    resolve(uiSrcDir, "features/pet-market/desktopPet.css"),
    "utf8",
  );
  assert.match(
    desktopPetCss,
    /\.pet-task-indeterminate\s*\{[^}]*animation:\s*none;/u,
    "桌宠气泡不定进度条非悬停默认态必须 animation: none，零后台 VSync 唤醒",
  );
  assert.match(
    desktopPetCss,
    /\.pet-task-spinner\s*\{[^}]*animation:\s*none;/u,
    "桌宠气泡执行图标非悬停默认态必须 animation: none",
  );
  assert.match(
    desktopPetCss,
    /\.desktop-pet-surface:hover\s+\.pet-task-indeterminate\s*\{[^}]*animation:\s*pet-task-progress/u,
  );
  assert.match(desktopPetCss, /@keyframes\s+pet-task-progress\s*\{[^}]*translate3d\(/u);
});
