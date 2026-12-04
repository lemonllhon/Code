import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const THEMES = [
  "zai-dark",
  "zai-light",
  "sepia-light",
  "midnight-blue",
  "forest-dark",
  "cinnabar",
  "inkpurple",
  "kraft",
];

test(
  "conversation elements render distinct theme-matched typography colors with WCAG AA contrast",
  { timeout: 240_000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("requestfailed", (req) =>
      errors.push(`requestfailed: ${req.url()} ${req.failure()?.errorText ?? ""}`),
    );
    t.after(() => assert.deepEqual(errors, [], diagnostics()));
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mkdir(".tmp/conversation-theme-typography", { recursive: true });

    const zhSnapshots = new Map();
    for (const lang of ["zh", "en"]) {
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/conversation-theme-typography.html?lang=${lang}`,
        { timeout: 60_000 },
      );
      await page
        .getByTestId("conversation-typography-canvas")
        .waitFor()
        .catch((error) => {
          throw new Error(`Fixture failed to mount: ${errors.join("\n")}\n${diagnostics()}`, {
            cause: error,
          });
        });

      for (const theme of THEMES) {
        await page.getByLabel("Fixture theme").selectOption(theme);
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.evaluate(() =>
          document.documentElement.style.setProperty("--ui-font-size", "14px"),
        );

        const metrics = await page.evaluate(() => {
          const canvas = document.createElement("canvas");
          canvas.width = 1;
          canvas.height = 1;
          const ctx = canvas.getContext("2d");

          const parseRgba = (value) => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.fillStyle = value;
            ctx.fillRect(0, 0, 1, 1);
            const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
            return [r, g, b, a / 255];
          };
          const composite = (fg, bg) => {
            const a = fg[3];
            return [
              Math.round(fg[0] * a + bg[0] * (1 - a)),
              Math.round(fg[1] * a + bg[1] * (1 - a)),
              Math.round(fg[2] * a + bg[2] * (1 - a)),
              1,
            ];
          };
          const luminance = ([r, g, b]) =>
            [r, g, b]
              .map((channel) => {
                const s = channel / 255;
                return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
              })
              .reduce((sum, channel, idx) => sum + channel * [0.2126, 0.7152, 0.0722][idx], 0);
          const contrast = (fgColor, bgColor) => {
            const bgRgba = parseRgba(bgColor);
            const fgRgba = parseRgba(fgColor);
            const l1 = luminance(fgRgba[3] < 1 ? composite(fgRgba, bgRgba) : fgRgba);
            const l2 = luminance(bgRgba);
            return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
          };
          const resolveSurfaceBg = (el, fallbackBg) => {
            let current = el;
            const layers = [];
            while (current && current !== document.documentElement) {
              const bg = getComputedStyle(current).backgroundColor;
              const rgba = parseRgba(bg);
              if (rgba[3] > 0) {
                layers.push(rgba);
                if (rgba[3] >= 0.999) break;
              }
              current = current.parentElement;
            }
            let acc = parseRgba(fallbackBg);
            for (const layer of layers.reverse()) {
              acc = composite(layer, acc);
            }
            return `rgb(${acc[0]}, ${acc[1]}, ${acc[2]})`;
          };

          const root = getComputedStyle(document.documentElement);
          const pageBg = root.getPropertyValue("--color-background").trim();
          const assistant = document.querySelector('[data-testid="fixture-assistant-section"]');
          const userBubble = document.querySelector('[data-v4-user-input-bubble="true"]');
          const marker = document.querySelector(
            '[data-testid="fixture-marker-section"] [data-row-kind="timelineMarker"]',
          );
          const historyLabel = document.querySelector(
            '[data-testid="fixture-history-section"] button[data-history-open] > span',
          );
          const reasoningLabel = document.querySelector(
            '[data-testid="fixture-work-section"] [data-reasoning-label="true"] > span > span',
          );
          const toolKind = document.querySelector(
            '[data-testid="fixture-work-section"] .tool-summary-kind-label',
          );
          const toolTarget = document.querySelector(
            '[data-testid="fixture-work-section"] .tool-summary-content button',
          );
          const navActiveTick = document.querySelector(
            '[data-testid="v4-turn-navigator"] button[data-active="true"] > span',
          );
          const bodyP = assistant.querySelector("p");
          const heading = assistant.querySelector("h2");
          const strong = assistant.querySelector("strong");
          const em = assistant.querySelector("em");
          const del = assistant.querySelector("del");
          const inlineCode = assistant.querySelector("code:not([data-block])");
          const link = assistant.querySelector("button[title^='https://']");
          const fileLink = assistant.querySelector("button[title$='package.json']");
          const blockquote = assistant.querySelector("blockquote");
          const tableHead = assistant.querySelector("th");
          const codeLabel = assistant.querySelector("[data-language] span.font-mono");
          const timestamp = assistant.querySelector("span.select-none");
          const mentions = Array.from(userBubble.querySelectorAll("span.inline-flex")).filter(
            (el) =>
              el.parentElement === userBubble.querySelector('[data-testid="fixture-user-text"]'),
          );

          const inspectText = (el) => {
            const style = getComputedStyle(el);
            const surface = resolveSurfaceBg(el, pageBg);
            return {
              color: style.color,
              bg: style.backgroundColor,
              borderTopWidth: Number.parseFloat(style.borderTopWidth),
              borderLeftColor: style.borderLeftColor,
              surface,
              contrast: contrast(style.color, surface),
            };
          };

          const forcedHeading = document.querySelector('[data-testid="forced-light-heading"]');
          const forcedCode = document.querySelector('[data-testid="forced-light-code"]');
          return {
            pageBg,
            body: inspectText(bodyP),
            heading: inspectText(heading),
            strong: inspectText(strong),
            em: inspectText(em),
            del: inspectText(del),
            inlineCode: inspectText(inlineCode),
            link: inspectText(link),
            fileLink: inspectText(fileLink),
            blockquote: inspectText(blockquote),
            tableHead: inspectText(tableHead),
            codeLabel: inspectText(codeLabel),
            timestamp: inspectText(timestamp),
            userBubble: inspectText(userBubble),
            mentions: mentions.map((el) => ({
              text: el.textContent?.trim(),
              ...inspectText(el),
            })),
            marker: inspectText(marker),
            historyLabel: inspectText(historyLabel),
            reasoningLabel: inspectText(reasoningLabel),
            toolKind: inspectText(toolKind),
            toolTarget: inspectText(toolTarget),
            navActiveTickBg: getComputedStyle(navActiveTick).backgroundColor,
            forcedLight: {
              headingColor: getComputedStyle(forcedHeading).color,
              codeColor: getComputedStyle(forcedCode).color,
            },
          };
        });

        // 核心视觉层次：各类语义元素必须与正文形成多色区分，不再退化为单色灰褐。
        assert.notEqual(metrics.heading.color, metrics.body.color, `${theme}: heading != body`);
        assert.notEqual(metrics.strong.color, metrics.body.color, `${theme}: strong != body`);
        assert.notEqual(metrics.strong.color, metrics.heading.color, `${theme}: strong != heading`);
        assert.notEqual(metrics.em.color, metrics.body.color, `${theme}: em != body`);
        assert.notEqual(metrics.del.color, metrics.body.color, `${theme}: del != body`);
        assert.notEqual(
          metrics.inlineCode.color,
          metrics.body.color,
          `${theme}: inlineCode != body`,
        );
        assert.ok(
          metrics.inlineCode.borderTopWidth >= 1,
          `${theme}: inlineCode needs hairline border`,
        );
        assert.notEqual(metrics.link.color, metrics.body.color, `${theme}: link != body`);
        assert.equal(metrics.fileLink.color, metrics.link.color, `${theme}: fileLink == link`);
        assert.notEqual(
          metrics.blockquote.color,
          metrics.body.color,
          `${theme}: blockquote != body`,
        );
        assert.notEqual(metrics.tableHead.color, metrics.body.color, `${theme}: tableHead != body`);
        assert.notEqual(
          metrics.tableHead.bg,
          "rgba(0, 0, 0, 0)",
          `${theme}: tableHead needs opaque band`,
        );
        assert.notEqual(metrics.codeLabel.color, metrics.body.color, `${theme}: codeLabel != body`);
        assert.notEqual(
          metrics.reasoningLabel.color,
          metrics.body.color,
          `${theme}: reasoning != body`,
        );
        assert.notEqual(metrics.toolKind.color, metrics.body.color, `${theme}: toolKind != body`);
        assert.notEqual(
          metrics.toolKind.color,
          metrics.reasoningLabel.color,
          `${theme}: toolKind != reasoning`,
        );
        assert.notEqual(metrics.marker.color, metrics.body.color, `${theme}: marker != body`);
        assert.equal(
          metrics.navActiveTickBg,
          metrics.heading.color,
          `${theme}: active turn tick follows heading accent`,
        );
        // 局部强制浅色（.theme-zai-light）必须保持草木灰会话色，不随深色根串色。
        assert.equal(metrics.forcedLight.headingColor, "rgb(36, 71, 143)");
        assert.equal(metrics.forcedLight.codeColor, "rgb(184, 59, 40)");

        // 全部文本元素在各自实际底色上的 WCAG AA 对比度均需 >= 4.5:1。
        const contrastTargets = [
          ["body", metrics.body],
          ["heading", metrics.heading],
          ["strong", metrics.strong],
          ["em", metrics.em],
          ["del", metrics.del],
          ["inlineCode", metrics.inlineCode],
          ["link", metrics.link],
          ["fileLink", metrics.fileLink],
          ["blockquote", metrics.blockquote],
          ["tableHead", metrics.tableHead],
          ["codeLabel", metrics.codeLabel],
          ["timestamp", metrics.timestamp],
          ["userBubble", metrics.userBubble],
          ["marker", metrics.marker],
          ["historyLabel", metrics.historyLabel],
          ["reasoningLabel", metrics.reasoningLabel],
          ["toolKind", metrics.toolKind],
          ["toolTarget", metrics.toolTarget],
          ...metrics.mentions.map((item, idx) => [`mention[${idx}](${item.text})`, item]),
        ];
        assert.equal(metrics.mentions.length, 6, `${theme}: should render all 6 mention kinds`);
        for (const [label, info] of contrastTargets) {
          assert.ok(
            info.contrast >= 4.5,
            `${theme} (${lang}) ${label} contrast ${info.contrast.toFixed(2)} < 4.5 (fg=${info.color}, surface=${info.surface})`,
          );
        }

        if (lang === "zh") {
          zhSnapshots.set(theme, metrics);
          await page.setViewportSize({ width: 1280, height: 1480 });
          await page.screenshot({
            path: `.tmp/conversation-theme-typography/${theme}-1280.png`,
          });
        }

        // 响应式桌面 / 手机与 14px / 20px 字号均不得发生横向溢出。
        for (const [width, height, font] of [
          [1280, 900, 14],
          [390, 844, 20],
        ]) {
          await page.setViewportSize({ width, height });
          await page.evaluate(
            (size) => document.documentElement.style.setProperty("--ui-font-size", `${size}px`),
            font,
          );
          assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
            `${theme}/${lang}/${width}px/${font}px horizontal overflow`,
          );
        }
      }
    }

    // 素笺褐（kraft）必须与落晖黄（sepia-light）在主背景和会话各语义色上明显区隔，不沦为相近色。
    const sepia = zhSnapshots.get("sepia-light");
    const kraft = zhSnapshots.get("kraft");
    assert.ok(sepia && kraft, "both sepia-light and kraft snapshots must be recorded");
    const rgb = (value) => value.match(/\d+/g).slice(0, 3).map(Number);
    const rgbDist = (a, b) => {
      const [r1, g1, b1] = rgb(a);
      const [r2, g2, b2] = rgb(b);
      return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
    };
    assert.ok(
      rgbDist(sepia.body.surface, kraft.body.surface) >= 65,
      `kraft background ${kraft.body.surface} must clearly separate from sepia-light ${sepia.body.surface}`,
    );
    for (const role of [
      "heading",
      "strong",
      "em",
      "inlineCode",
      "link",
      "reasoningLabel",
      "toolKind",
    ]) {
      assert.ok(
        rgbDist(sepia[role].color, kraft[role].color) >= 55,
        `kraft ${role} (${kraft[role].color}) must not look close to sepia-light (${sepia[role].color})`,
      );
    }

    // system 模式必须跟随系统明暗映射到草木灰 / 暗夜黑会话色板。
    await page.setViewportSize({ width: 1280, height: 900 });
    for (const [colorScheme, expectedHeading] of [
      ["light", "rgb(36, 71, 143)"],
      ["dark", "rgb(157, 178, 255)"],
    ]) {
      await page.emulateMedia({ colorScheme });
      await page.getByLabel("Fixture theme").selectOption("system");
      const headingColor = await page
        .locator('[data-testid="fixture-assistant-section"] h2')
        .evaluate((el) => getComputedStyle(el).color);
      assert.equal(headingColor, expectedHeading, `system/${colorScheme} heading color`);
    }
  },
);
