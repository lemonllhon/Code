import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

async function assertTooltipInsideBounds(page, label) {
  const tooltip = page.locator('[data-slot="tooltip-content"]').first();
  await tooltip.waitFor();
  const metrics = await tooltip.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const childBoxes = [...element.querySelectorAll("span, div, kbd")].map((node) => {
      const rect = node.getBoundingClientRect();
      return {
        tag: node.tagName,
        left: rect.left,
        right: rect.right,
        width: rect.width,
      };
    });
    return {
      left: box.left,
      right: box.right,
      width: box.width,
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      viewportWidth: window.innerWidth,
      maxChildRight: childBoxes.reduce((max, item) => Math.max(max, item.right), box.left),
      minChildLeft: childBoxes.reduce((min, item) => Math.min(min, item.left), box.right),
    };
  });
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 1,
    `${label}: tooltip 水平滚动溢出 (${JSON.stringify(metrics)})`,
  );
  assert.ok(
    metrics.maxChildRight <= metrics.right + 0.5,
    `${label}: 子文本冲出 tooltip 右边框 (${JSON.stringify(metrics)})`,
  );
  assert.ok(
    metrics.minChildLeft >= metrics.left - 0.5,
    `${label}: 子文本越出 tooltip 左边框 (${JSON.stringify(metrics)})`,
  );
  assert.ok(
    metrics.right <= metrics.viewportWidth + 0.5 && metrics.left >= -0.5,
    `${label}: tooltip 超出视口 (${JSON.stringify(metrics)})`,
  );
}

test(
  "长无空格路径在 Tooltip 内完整折行不越界，窗口失焦/隐藏后特效动画与前景秒表彻底暂停并在激活时恢复",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);

    for (const { width, theme } of [
      { width: 1280, theme: "sepia-light" },
      { width: 390, theme: "zai-dark" },
    ]) {
      await t.test(`Tooltip 折行防越界 (${width}px / ${theme})`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 820 } });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        try {
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/tooltip-and-window-pause.html?theme=${theme}`,
          );
          const trigger = page.getByTestId("tool-summary-trigger-bash-long-command");
          await trigger.waitFor();
          await trigger.hover();
          await assertTooltipInsideBounds(page, `无描述长命令 (${width}px)`);

          await page.keyboard.press("Escape");
          await page.mouse.move(0, 0);
          await page.locator('[data-slot="tooltip-content"]').waitFor({ state: "detached" });

          await page.getByTestId("described-tooltip-trigger").hover();
          await assertTooltipInsideBounds(page, `带描述长路径 (${width}px)`);

          await page.keyboard.press("Escape");
          await page.mouse.move(0, 0);
          await page.locator('[data-slot="tooltip-content"]').waitFor({ state: "detached" });

          await page.getByText("执行失败", { exact: true }).hover();
          await assertTooltipInsideBounds(page, `失败态状态 Tooltip (${width}px)`);

          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      });
    }

    await t.test(
      "窗口失焦/隐藏暂停粒子、animate-spin 与前景秒表，遮挡恢复不误唤醒，激活瞬间恢复",
      async () => {
        const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        try {
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/tooltip-and-window-pause.html?theme=sepia-light`,
          );
          const clock = page.getByTestId("foreground-clock-probe");
          await clock.waitFor();

          const readAnimationState = () =>
            page.evaluate(() => {
              const spark = document.querySelector(".composer-model-spark");
              const spinner = document.querySelector('[data-testid="pause-spinner"] .animate-spin');
              const cardHeaderSpinner = document.querySelector(
                '[data-testid="live-work-card-probe"] [data-conversation-history-header] .animate-spin',
              );
              const cardStepSpinner = document.querySelector(
                '[data-testid="live-work-card-probe"] [data-testid="conversation-work-card-checklist"] .animate-spin',
              );
              const cardActivitySpinner = document.querySelector(
                '[data-testid="live-work-card-probe"] [data-testid="conversation-live-activity-status"] .animate-spin',
              );
              const cardLiveText = document.querySelector(
                '[data-testid="live-work-card-probe"] .animated-gradient-text',
              );
              const sidebarSpark = document.querySelector(
                '[data-testid="sidebar-running-indicator-probe"] .sidebar-running-spark-main',
              );
              return {
                focus: document.documentElement.dataset.lcodeWindowFocus,
                visibility: document.documentElement.dataset.lcodeVisibility,
                sparkPlayState: spark ? getComputedStyle(spark).animationPlayState : null,
                sparkWillChange: spark ? getComputedStyle(spark).willChange : null,
                spinnerPlayState: spinner ? getComputedStyle(spinner).animationPlayState : null,
                cardHeaderSpinnerPlayState: cardHeaderSpinner
                  ? getComputedStyle(cardHeaderSpinner).animationPlayState
                  : null,
                cardStepSpinnerPlayState: cardStepSpinner
                  ? getComputedStyle(cardStepSpinner).animationPlayState
                  : null,
                cardActivitySpinnerPlayState: cardActivitySpinner
                  ? getComputedStyle(cardActivitySpinner).animationPlayState
                  : null,
                cardLiveTextPlayState: cardLiveText
                  ? getComputedStyle(cardLiveText).animationPlayState
                  : null,
                cardLiveTextWillChange: cardLiveText
                  ? getComputedStyle(cardLiveText).willChange
                  : null,
                sidebarSparkPlayState: sidebarSpark
                  ? getComputedStyle(sidebarSpark).animationPlayState
                  : null,
                sidebarSparkWillChange: sidebarSpark
                  ? getComputedStyle(sidebarSpark).willChange
                  : null,
              };
            });

          const initial = await readAnimationState();
          assert.equal(initial.focus, "focused");
          assert.equal(initial.visibility, "visible");
          assert.equal(initial.sparkPlayState, "running");
          assert.equal(initial.spinnerPlayState, "running");
          assert.equal(initial.cardHeaderSpinnerPlayState, "running");
          assert.equal(initial.cardStepSpinnerPlayState, "running");
          assert.equal(initial.cardActivitySpinnerPlayState, "running");
          assert.equal(initial.cardLiveTextPlayState, "running");
          assert.equal(initial.sidebarSparkPlayState, "running");
          assert.match(initial.sparkWillChange ?? "", /transform/u);
          assert.equal(initial.cardLiveTextWillChange, "opacity");
          assert.match(initial.sidebarSparkWillChange ?? "", /transform/u);

          // 等待前景时钟实际推进
          const rendersBeforeTick = Number(await clock.getAttribute("data-renders"));
          await page.waitForFunction(
            (minRenders) =>
              Number(
                document
                  .querySelector('[data-testid="foreground-clock-probe"]')
                  ?.getAttribute("data-renders"),
              ) > minRenders,
            rendersBeforeTick,
          );

          // 切换到别的软件（blur，未最小化）：装饰粒子与非活跃区 spinner 暂停，但运行中执行卡片保持动画不卡住
          await page.evaluate(() => {
            document.hasFocus = () => false;
            window.dispatchEvent(new Event("blur"));
          });
          await page.waitForFunction(
            () => document.documentElement.dataset.lcodeWindowFocus === "blurred",
          );

          const blurred = await readAnimationState();
          assert.equal(blurred.sparkPlayState, "paused");
          assert.equal(blurred.spinnerPlayState, "paused");
          assert.equal(blurred.sparkWillChange, "auto");
          assert.equal(blurred.cardHeaderSpinnerPlayState, "running");
          assert.equal(blurred.cardStepSpinnerPlayState, "running");
          assert.equal(blurred.cardActivitySpinnerPlayState, "running");
          assert.equal(blurred.cardLiveTextPlayState, "running");
          assert.equal(blurred.cardLiveTextWillChange, "opacity");
          assert.equal(blurred.sidebarSparkPlayState, "running");
          assert.match(blurred.sidebarSparkWillChange ?? "", /transform/u);

          // 失焦后等待 350ms（> 3 个 100ms 周期），确认前景时钟不再触发任何 React 重渲染
          await page.waitForTimeout(30);
          const rendersAtBlur = Number(await clock.getAttribute("data-renders"));
          await page.waitForTimeout(350);
          assert.equal(
            Number(await clock.getAttribute("data-renders")),
            rendersAtBlur,
            "失焦期间前景时钟不应继续触发重渲染",
          );

          // 模拟窗口最小化/隐藏（hidden）：此时不可见，连同活跃执行卡片也一并暂停并释放合成层
          await page.evaluate(() => {
            Object.defineProperty(document, "hidden", { configurable: true, value: true });
            document.dispatchEvent(new Event("visibilitychange"));
          });
          const hiddenState = await readAnimationState();
          assert.equal(hiddenState.visibility, "hidden");
          assert.equal(hiddenState.cardHeaderSpinnerPlayState, "paused");
          assert.equal(hiddenState.cardStepSpinnerPlayState, "paused");
          assert.equal(hiddenState.cardActivitySpinnerPlayState, "paused");
          assert.equal(hiddenState.cardLiveTextPlayState, "paused");
          assert.equal(hiddenState.cardLiveTextWillChange, "auto");
          assert.equal(hiddenState.sidebarSparkPlayState, "paused");
          assert.equal(hiddenState.sidebarSparkWillChange, "auto");

          // 恢复可见但焦点仍在其他软件：装饰项保持 blurred 暂停，运行中执行卡片恢复动画
          await page.evaluate(() => {
            delete document.hidden;
            document.dispatchEvent(new Event("visibilitychange"));
          });
          const afterOccludedRestore = await readAnimationState();
          assert.equal(afterOccludedRestore.focus, "blurred");
          assert.equal(afterOccludedRestore.sparkPlayState, "paused");
          assert.equal(afterOccludedRestore.spinnerPlayState, "paused");
          assert.equal(afterOccludedRestore.cardHeaderSpinnerPlayState, "running");
          assert.equal(afterOccludedRestore.cardStepSpinnerPlayState, "running");
          assert.equal(afterOccludedRestore.cardActivitySpinnerPlayState, "running");
          assert.equal(afterOccludedRestore.cardLiveTextPlayState, "running");
          assert.equal(afterOccludedRestore.sidebarSparkPlayState, "running");
          await page.waitForTimeout(250);
          assert.equal(
            Number(await clock.getAttribute("data-renders")),
            rendersAtBlur,
            "失焦经遮挡恢复可见但未聚焦时，秒表不得被误唤醒",
          );

          // 用户切回并激活软件（focus）：特效与秒表立即恢复且第一时间刷新时间戳
          const nowBeforeFocus = Number(await clock.getAttribute("data-now"));
          await page.evaluate(() => {
            document.hasFocus = () => true;
            window.dispatchEvent(new Event("focus"));
          });
          await page.waitForFunction(
            () => document.documentElement.dataset.lcodeWindowFocus === "focused",
          );
          const resumed = await readAnimationState();
          assert.equal(resumed.sparkPlayState, "running");
          assert.equal(resumed.spinnerPlayState, "running");
          assert.match(resumed.sparkWillChange ?? "", /transform/u);
          await page.waitForFunction(
            (prevNow) =>
              Number(
                document
                  .querySelector('[data-testid="foreground-clock-probe"]')
                  ?.getAttribute("data-now"),
              ) > prevNow,
            nowBeforeFocus,
          );

          // 独立桌宠气泡：非悬停默认态零持续 CSS 动画（0Hz GPU 唤醒），悬停才按需播放，reduced-motion 下始终为 none
          const readPetBubbleAnimations = () =>
            page.evaluate(() => {
              const bar = document.querySelector(".pet-task-indeterminate");
              const spinner = document.querySelector(".pet-task-spinner");
              return {
                barAnim: bar ? getComputedStyle(bar).animationName : null,
                barWillChange: bar ? getComputedStyle(bar).willChange : null,
                spinnerAnim: spinner ? getComputedStyle(spinner).animationName : null,
                spinnerWillChange: spinner ? getComputedStyle(spinner).willChange : null,
              };
            });
          await page.mouse.move(0, 0);
          const petIdle = await readPetBubbleAnimations();
          assert.equal(petIdle.barAnim, "none");
          assert.equal(petIdle.barWillChange, "auto");
          assert.equal(petIdle.spinnerAnim, "none");
          assert.equal(petIdle.spinnerWillChange, "auto");

          await page.getByTestId("desktop-pet-surface-probe").hover();
          const petHovered = await readPetBubbleAnimations();
          assert.equal(petHovered.barAnim, "pet-task-progress");
          assert.equal(petHovered.spinnerAnim, "pet-task-spin");

          await page.emulateMedia({ reducedMotion: "reduce" });
          const petReduced = await readPetBubbleAnimations();
          assert.equal(petReduced.barAnim, "none");
          assert.equal(petReduced.spinnerAnim, "none");
          const sidebarReduced = await page.evaluate(() => {
            const spark = document.querySelector(
              '[data-testid="sidebar-running-indicator-probe"] .sidebar-running-spark-main',
            );
            return spark
              ? {
                  anim: getComputedStyle(spark).animationName,
                  willChange: getComputedStyle(spark).willChange,
                }
              : null;
          });
          assert.equal(sidebarReduced?.anim, "none");
          assert.equal(sidebarReduced?.willChange, "auto");

          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      },
    );
  },
);
