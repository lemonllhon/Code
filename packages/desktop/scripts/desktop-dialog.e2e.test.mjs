import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import tailwindcss from "@tailwindcss/vite";
import { chromium } from "playwright-core";
import { build } from "vite";
import { desktopRoot } from "./main-runtime-test-fixture.mjs";

const rendererRoot = resolve(desktopRoot, "src/renderer");

// 为独立 Electron 轻量弹窗（关于 / 端点输入 / 强制升级）提供真实 Chromium 交互契约测试。
test("desktop lightweight dialogs render shared @lcode/ui controls and typed IPC actions", async (t) => {
  // 只挂载组件会漏掉独立入口未生成的 Tailwind 样式，按实际 HTML 入口编译并只替代 preload。
  const { output } = await build({
    configFile: false,
    root: rendererRoot,
    logLevel: "error",
    plugins: [tailwindcss()],
    build: {
      write: false,
      assetsInlineLimit: Infinity,
      rollupOptions: { input: resolve(rendererRoot, "desktop-dialog.html") },
    },
  });
  const browser = await chromium.launch({ executablePath: process.env.LCODE_TEST_BROWSER_PATH });
  t.after(() => browser.close());

  async function mountDialog(initialState, fontSize = 14) {
    const viewport =
      initialState.kind === "about" ? { width: 256, height: 312 } : { width: 520, height: 360 };
    const page = await browser.newPage({ viewport });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("http://dialog.test/**", (route) => {
      const name = new URL(route.request().url()).pathname.slice(1);
      const file = output.find((item) => item.fileName === name);
      if (!file) return route.abort();
      if (file.type === "chunk")
        return route.fulfill({ body: file.code, contentType: "text/javascript" });
      return route.fulfill({
        body: file.source,
        contentType: name.endsWith(".css") ? "text/css" : "text/html; charset=utf-8",
      });
    });
    await page.addInitScript(
      ({ state, fontSize }) => {
        localStorage.setItem("lcode-ui-font-size-px", String(fontSize));
        window.__dialogActions = [];
        window.__dialogHeights = [];
        window.desktopDialog = {
          getInitialState: async () => state,
          onState: (listener) => {
            window.__pushDialogState = listener;
            return () => delete window.__pushDialogState;
          },
          dispatch: (action) => window.__dialogActions.push(action),
          setHeight: (height) => window.__dialogHeights.push(height),
        };
      },
      { state: initialState, fontSize },
    );
    await page.goto("http://dialog.test/desktop-dialog.html");
    return { page, errors };
  }

  for (const copy of [
    {
      locale: "zh-CN",
      versionLabel: "版本",
      copyright: "版权所有 © 2026 LCode。",
      optimizationLine: "",
      okButtonLabel: "确定",
      fontSize: 14,
    },
    {
      locale: "en-US",
      versionLabel: "version",
      copyright: "Copyright © 2026 LCode.",
      optimizationLine: "Optimized for Apple Silicon.",
      okButtonLabel: "OK",
      fontSize: 20,
    },
  ]) {
    await t.test(
      `About dialog keeps the logo square and the button below the text (${copy.locale})`,
      async () => {
        const { fontSize, ...labels } = copy;
        const { page, errors } = await mountDialog(
          {
            kind: "about",
            applicationName: "LCode Desktop App",
            appVersion: "5.4.0",
            ...labels,
          },
          fontSize,
        );
        try {
          const okButton = page.getByRole("button", { name: labels.okButtonLabel });
          await okButton.waitFor();
          assert.equal(await okButton.getAttribute("data-slot"), "button");
          assert.match(await page.getByRole("heading").innerText(), /LCode Desktop App/);
          const logo = await page
            .getByRole("dialog")
            .locator("img")
            .evaluate((img) => {
              const { x, width, height } = img.parentElement.getBoundingClientRect();
              return { x, width, height };
            });
          const button = await okButton.boundingBox();
          const copyright = await page.getByText(labels.copyright).boundingBox();
          const viewport = page.viewportSize();
          assert.equal(
            await okButton.evaluate((element) => element === document.activeElement),
            true,
          );
          assert.equal(
            await page
              .getByRole("heading")
              .evaluate((heading) => getComputedStyle(heading).fontSize),
            `${fontSize}px`,
          );
          assert.equal(viewport.height - button.y - button.height, 16);
          assert.equal(button.x + button.width / 2, viewport.width / 2);
          assert.ok(button.y - copyright.y - copyright.height >= 16);
          assert.equal(logo.x + logo.width / 2, viewport.width / 2);
          assert.equal(logo.width, logo.height);
          assert.equal(logo.width, 52);
          await okButton.click();
          await page.keyboard.press("Escape");
          assert.deepEqual(await page.evaluate(() => window.__dialogActions), [
            { type: "close" },
            { type: "close" },
          ]);
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      },
    );
  }

  await t.test(
    "Endpoint prompt uses shared Input/Label/Button and submits or cancels via IPC",
    async () => {
      const { page, errors } = await mountDialog({
        kind: "endpoint-prompt",
        locale: "en-US",
        title: "LCode Endpoint",
        label: "LCode endpoint origin",
        placeholder: "https://endpoint.example.com",
        hint: "Use an http or https origin.",
        cancelLabel: "Cancel",
        saveLabel: "Save",
        currentValue: "https://old.example.com",
      });
      try {
        const input = page.getByLabel("LCode endpoint origin");
        await input.waitFor();
        assert.equal(await input.getAttribute("data-slot"), "input");
        assert.equal(await input.inputValue(), "https://old.example.com");
        await input.fill("https://new.example.com");
        await page.getByRole("button", { name: "Save" }).click();
        await page.getByRole("button", { name: "Cancel" }).click();
        await page.keyboard.press("Escape");
        assert.deepEqual(await page.evaluate(() => window.__dialogActions), [
          { type: "submit-endpoint", value: "https://new.example.com" },
          { type: "cancel-endpoint" },
          { type: "cancel-endpoint" },
        ]);
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    },
  );

  await t.test(
    "Force update prompt drives Progress, compact height, and close confirmation",
    async () => {
      const baseState = {
        kind: "force-update",
        locale: "zh-CN",
        title: "需要升级 LCode",
        message: "当前版本过低，请升级后再使用。",
        detailLines: ["当前版本：5.3.0", "最低版本：5.4.0"],
        autoButton: "自动升级",
        manualButton: "手动升级",
        quitButton: "退出",
        iconDataUrl: null,
        phase: { kind: "idle" },
      };
      const { page, errors } = await mountDialog(baseState);
      try {
        const autoBtn = page.getByRole("button", { name: "自动升级" });
        await autoBtn.waitFor();
        assert.equal(await autoBtn.getAttribute("data-slot"), "button");
        await page.locator('[data-role="detail"]').waitFor();

        await autoBtn.click();
        assert.deepEqual(await page.evaluate(() => window.__dialogActions), [
          { type: "force-update-action", action: "auto" },
        ]);

        // 主进程推送 downloading 状态：隐藏版本卡片、切紧凑高度 232、显示共享 Progress
        await page.evaluate((next) => window.__pushDialogState(next), {
          ...baseState,
          phase: { kind: "downloading", version: "5.4.0", progress: "65" },
        });
        await page.locator('[data-slot="progress"]').waitFor();
        assert.equal(
          await page.locator('[data-slot="progress"]').getAttribute("aria-valuenow"),
          "65",
        );
        assert.equal(await page.locator('[data-role="detail"]').count(), 0);
        assert.equal(await page.locator('[data-role="progress-text"]').innerText(), "65%");
        assert.equal((await page.evaluate(() => window.__dialogHeights)).at(-1), 232);

        // 下载中点击退出进入二次确认，而不直接退出
        await page.locator('[data-role="quit-button"]').click();
        assert.equal(
          await page.locator('[data-role="status-title"]').innerText(),
          "自动升级正在进行",
        );
        assert.equal((await page.evaluate(() => window.__dialogActions)).length, 1);

        // 确认关闭后派发 quit 动作
        await page.getByRole("button", { name: "确认关闭" }).click();
        assert.deepEqual(await page.evaluate(() => window.__dialogActions), [
          { type: "force-update-action", action: "auto" },
          { type: "force-update-action", action: "quit" },
        ]);
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    },
  );
});
