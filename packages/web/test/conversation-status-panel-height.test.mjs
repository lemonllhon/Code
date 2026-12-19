import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "状态面板宽屏自适应伸展利用下方空间、分屏限高且滚动时固定顶栏零重叠",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const waitFrames = (page) =>
      page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );

    await t.test("1440px 宽屏高窗格、紧凑态透传与 420px 分屏滚动防重叠", async () => {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/git-commit-dialog.html?statusPanelStage`,
          { waitUntil: "domcontentloaded" },
        );
        await page.waitForFunction(() => globalThis.__statusPanelStageFixture?.ready());
        const panel = page.getByTestId("chat-summary-panel");
        await panel.waitFor({ state: "visible" });

        // 展开项目规则与记忆召回，叠加 Git + 角色应自然突破旧 512px (32rem) 上限并贴合 860px 窗格可用区
        await panel.getByTestId("status-panel-context-project-rules").click();
        await panel.getByTestId("status-panel-context-memory-recall").click();
        await waitFrames(page);

        await mkdir(".artifacts/conversation-status-panel", { recursive: true });
        await page.screenshot({
          path: ".artifacts/conversation-status-panel/wide-adaptive-1440.png",
        });

        const wideMetrics = await panel.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const chrome = element.querySelector('[data-status-panel-chrome="true"]');
          const scroller = element.querySelector(".lcode-panel-scroll.lcode-panel-scroll-card");
          return {
            height: rect.height,
            chromeBottom: chrome?.getBoundingClientRect().bottom ?? 0,
            scrollerTop: scroller?.getBoundingClientRect().top ?? 0,
            overflowsPane: rect.bottom > 860 - 15,
          };
        });
        assert.ok(
          wideMetrics.height > 540,
          `宽屏展开卡片应突破旧 512px 上限利用下方空间，实际高度 ${wideMetrics.height}px`,
        );
        assert.ok(
          wideMetrics.height <= 860 - 32 + 1,
          `宽屏展开卡片不得超出窗格净高 (828px)，实际高度 ${wideMetrics.height}px`,
        );
        assert.equal(wideMetrics.overflowsPane, false, "卡片底部应保留 16px 呼吸间距");
        assert.ok(
          wideMetrics.chromeBottom <= wideMetrics.scrollerTop + 1,
          `固定顶栏应严格位于滚动容器上方: ${JSON.stringify(wideMetrics)}`,
        );

        // 手动切为 inline/panel 模式同样继承宽屏全高自适应
        await page.evaluate(() =>
          globalThis.__statusPanelStageFixture.configure({
            layoutMode: "inline",
            variant: "panel",
          }),
        );
        await waitFrames(page);
        const inlineHeight = await panel.evaluate((el) => el.getBoundingClientRect().height);
        assert.ok(inlineHeight > 540 && inlineHeight <= 860 - 32 + 1);

        // 矮分屏窗格（420px）下自动受限于窗格净高（<= 388px），滚动后顶栏不与任何滚入内容重叠
        await page.evaluate(() =>
          globalThis.__statusPanelStageFixture.configure({
            stageHeight: 420,
            layoutMode: "auto",
            variant: null,
          }),
        );
        await waitFrames(page);
        const splitMetrics = await panel.evaluate((element) => {
          const scroller = element.querySelector(".lcode-panel-scroll.lcode-panel-scroll-card");
          const chrome = element.querySelector('[data-status-panel-chrome="true"]');
          if (!scroller || !chrome) return { ok: false, reason: "missing scroller or chrome" };
          scroller.scrollTop = 220;
          const panelRect = element.getBoundingClientRect();
          const chromeRect = chrome.getBoundingClientRect();
          const scrollerRect = scroller.getBoundingClientRect();
          const targets = Array.from(
            scroller.querySelectorAll(
              '[data-testid^="status-panel-role-"], [data-testid^="status-panel-context-"]',
            ),
          );
          const overlapped = targets.filter((node) => {
            const r = node.getBoundingClientRect();
            const visibleTop = Math.max(r.top, scrollerRect.top);
            const visibleBottom = Math.min(r.bottom, scrollerRect.bottom);
            if (visibleBottom <= visibleTop) return false;
            return visibleTop < chromeRect.bottom - 0.5;
          });
          return {
            ok: true,
            panelHeight: panelRect.height,
            scrollHeight: scroller.scrollHeight,
            clientHeight: scroller.clientHeight,
            scrollTop: scroller.scrollTop,
            chromeBottom: chromeRect.bottom,
            scrollerTop: scrollerRect.top,
            overlappedCount: overlapped.length,
          };
        });
        await page.screenshot({
          path: ".artifacts/conversation-status-panel/split-scrolled-1440.png",
        });
        assert.equal(splitMetrics.ok, true);
        assert.ok(
          splitMetrics.panelHeight <= 420 - 32 + 1,
          `分屏下卡片高度不得超过窗格净高 (388px)，实际 ${splitMetrics.panelHeight}px`,
        );
        assert.ok(
          splitMetrics.scrollHeight > splitMetrics.clientHeight && splitMetrics.scrollTop > 0,
          `分屏内容溢出时外层滚动容器应可滚动: ${JSON.stringify(splitMetrics)}`,
        );
        assert.ok(
          splitMetrics.chromeBottom <= splitMetrics.scrollerTop + 1,
          `滚动后顶栏必须严格隔离在滚动视口之上: ${JSON.stringify(splitMetrics)}`,
        );
        assert.equal(splitMetrics.overlappedCount, 0, "滚动后固定顶栏不得与任何滚入内容重叠");

        // 内容较少时应紧凑贴合内容高度，且卡片下方留白区域保持点击透传（pointer-events-none）
        await page.evaluate(() =>
          globalThis.__statusPanelStageFixture.configure({
            stageHeight: 860,
            richContent: false,
            layoutMode: "auto",
            variant: null,
          }),
        );
        await waitFrames(page);
        const compactMetrics = await page.evaluate(() => {
          const panelEl = document.querySelector('[data-testid="chat-summary-panel"]');
          const underlay = document.querySelector('[data-testid="stage-underlay"]');
          if (!panelEl || !underlay) return null;
          const panelRect = panelEl.getBoundingClientRect();
          const underlayRect = underlay.getBoundingClientRect();
          const hit = document.elementFromPoint(
            underlayRect.left + underlayRect.width / 2,
            underlayRect.top + underlayRect.height / 2,
          );
          return {
            panelHeight: panelRect.height,
            alignedUnderPanel:
              underlayRect.left >= panelRect.left &&
              underlayRect.right <= panelRect.right &&
              underlayRect.top > panelRect.bottom,
            underlayHit: hit === underlay || underlay.contains(hit),
          };
        });
        assert.ok(
          compactMetrics && compactMetrics.panelHeight < 300,
          `短内容卡片不应强行拉满全高: ${JSON.stringify(compactMetrics)}`,
        );
        assert.equal(
          compactMetrics.alignedUnderPanel,
          true,
          `透传探针必须位于状态卡片正下方列内: ${JSON.stringify(compactMetrics)}`,
        );
        assert.equal(compactMetrics.underlayHit, true, "卡片下方空白区域必须保持点击透传");
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    });

    await t.test("390px 窄屏/手机浮层仍受 min(64dvh, 32rem) 保护且滚动零重叠", async () => {
      const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/git-commit-dialog.html?statusPanelStage&english`,
          { waitUntil: "domcontentloaded" },
        );
        await page.waitForFunction(() => globalThis.__statusPanelStageFixture?.ready());
        await page.evaluate(() =>
          globalThis.__statusPanelStageFixture.configure({
            stageHeight: 860,
            richContent: true,
            layoutMode: "inline",
            variant: "panel",
          }),
        );
        await waitFrames(page);
        const panel = page.getByTestId("chat-summary-panel");
        await panel.getByTestId("status-panel-context-project-rules").click();
        await panel.getByTestId("status-panel-context-memory-recall").click();
        await waitFrames(page);

        const mobileMetrics = await panel.evaluate((element) => {
          const scroller = element.querySelector(".lcode-panel-scroll.lcode-panel-scroll-card");
          const chrome = element.querySelector('[data-status-panel-chrome="true"]');
          if (!scroller || !chrome) return null;
          scroller.scrollTop = 180;
          return {
            panelHeight: element.getBoundingClientRect().height,
            chromeBottom: chrome.getBoundingClientRect().bottom,
            scrollerTop: scroller.getBoundingClientRect().top,
            scrollHeight: scroller.scrollHeight,
            clientHeight: scroller.clientHeight,
          };
        });
        await page.screenshot({
          path: ".artifacts/conversation-status-panel/mobile-panel-390.png",
        });
        assert.ok(mobileMetrics !== null);
        assert.ok(
          mobileMetrics.panelHeight <= 513,
          `窄屏/手机浮层必须保持 <= 512px (32rem) 护栏，实际 ${mobileMetrics.panelHeight}px`,
        );
        assert.ok(mobileMetrics.scrollHeight > mobileMetrics.clientHeight);
        assert.ok(mobileMetrics.chromeBottom <= mobileMetrics.scrollerTop + 1);
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    });

    await t.test(
      "全部 8 套主题保持表面分层、实色圆点、静态徽标与按钮区分及 >=4.5 对比度",
      async () => {
        const themes = [
          { id: "zai-dark", classes: "dark theme-zai-dark" },
          { id: "zai-light", classes: "theme-zai-light" },
          { id: "sepia-light", classes: "theme-sepia-light" },
          { id: "midnight-blue", classes: "theme-midnight-blue" },
          { id: "forest-dark", classes: "theme-forest-dark" },
          { id: "cinnabar", classes: "theme-cinnabar" },
          { id: "inkpurple", classes: "dark theme-inkpurple" },
          { id: "kraft", classes: "theme-kraft" },
        ];
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        await page.emulateMedia({ reducedMotion: "reduce" });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        try {
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/git-commit-dialog.html?statusPanelStage`,
            { waitUntil: "domcontentloaded" },
          );
          await page.waitForFunction(() => globalThis.__statusPanelStageFixture?.ready());
          const panel = page.getByTestId("chat-summary-panel");
          await panel.waitFor({ state: "visible" });
          await panel.getByTestId("status-panel-context-project-rules").click();
          await panel.getByTestId("status-panel-context-memory-recall").click();
          await waitFrames(page);

          for (const theme of themes) {
            await page.evaluate((cls) => {
              document.documentElement.className = cls;
            }, theme.classes);
            await waitFrames(page);
            const metrics = await panel.evaluate((element) => {
              const root = getComputedStyle(document.documentElement);
              const canvas = document.createElement("canvas");
              const ctx = canvas.getContext("2d");
              const rgba = (cssColor) => {
                ctx.clearRect(0, 0, 1, 1);
                ctx.fillStyle = cssColor;
                ctx.fillRect(0, 0, 1, 1);
                return Array.from(ctx.getImageData(0, 0, 1, 1).data);
              };
              const lum = (token) => {
                const [r, g, b] = rgba(root.getPropertyValue(token).trim());
                return [r, g, b]
                  .map((v) => v / 255)
                  .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
                  .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
              };
              const cr = (a, b) => {
                const x = lum(a);
                const y = lum(b);
                return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
              };
              const popoverBg = getComputedStyle(element).backgroundColor;
              const popoverBorder = getComputedStyle(element).borderTopColor;
              const roleCard = element.querySelector('[data-testid="status-panel-role-frontend"]');
              const dot = roleCard?.querySelector("span");
              const dotAlpha = dot ? rgba(getComputedStyle(dot).backgroundColor)[3] : 0;
              const memoryRow = element.querySelector(
                '[data-testid="status-panel-context-memory-item"]',
              );
              const tagBorderWidth = memoryRow
                ? parseFloat(getComputedStyle(memoryRow.querySelector("span")).borderTopWidth)
                : -1;
              const muteBtn = element.querySelector(
                '[data-testid="status-panel-context-memory-mute-toggle"]',
              );
              const muteBorderWidth = muteBtn
                ? parseFloat(getComputedStyle(muteBtn).borderTopWidth)
                : -1;
              return {
                popoverDiffBorder: popoverBg !== popoverBorder,
                subtleDiffSubtlest:
                  root.getPropertyValue("--color-foreground-subtle").trim() !==
                  root.getPropertyValue("--color-foreground-subtlest").trim(),
                fgPopover: cr("--color-foreground", "--color-popover"),
                subtlePopover: cr("--color-foreground-subtle", "--color-popover"),
                subtleSelected: cr("--color-foreground-subtle", "--color-selected"),
                subtlestInput: cr("--color-foreground-subtlest", "--color-input"),
                dotOpaque: dotAlpha >= 250,
                tagBorderless: tagBorderWidth === 0,
                muteBordered: muteBorderWidth >= 1,
              };
            });
            assert.equal(metrics.popoverDiffBorder, true, `${theme.id}: 浮层底色与边框必须可区分`);
            assert.equal(metrics.subtleDiffSubtlest, true, `${theme.id}: 次级与弱提示文字必须区分`);
            assert.ok(metrics.fgPopover >= 4.5, `${theme.id} fg/popover=${metrics.fgPopover}`);
            assert.ok(
              metrics.subtlePopover >= 4.5,
              `${theme.id} subtle/popover=${metrics.subtlePopover}`,
            );
            assert.ok(
              metrics.subtleSelected >= 4.5,
              `${theme.id} subtle/selected=${metrics.subtleSelected}`,
            );
            assert.ok(
              metrics.subtlestInput >= 4.5,
              `${theme.id} subtlest/input=${metrics.subtlestInput}`,
            );
            assert.equal(
              metrics.dotOpaque,
              true,
              `${theme.id}: 角色圆点应使用不透明实色而非半透灰`,
            );
            assert.equal(metrics.tagBorderless, true, `${theme.id}: 静态类型徽标应无描边轻雾化`);
            assert.equal(metrics.muteBordered, true, `${theme.id}: 屏蔽操作按钮应保留清晰描边`);
          }
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      },
    );
  },
);
