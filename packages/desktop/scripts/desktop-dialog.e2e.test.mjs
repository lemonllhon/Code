import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";
import { desktopRoot } from "./main-runtime-test-fixture.mjs";

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve("tsup"))("esbuild");
const rendererSrcDir = resolve(desktopRoot, "src/renderer/src");
const uiSrcDir = resolve(desktopRoot, "../ui/src");

// 为独立 Electron 轻量弹窗（关于 / 端点输入 / 强制升级）提供真实 Chromium 交互契约测试。
test("desktop lightweight dialogs render shared @lcode/ui controls and typed IPC actions", async (t) => {
  const entrySource = `
    import { createElement, useCallback, useEffect, useState } from "react";
    import { createRoot } from "react-dom/client";
    import { DesktopAboutDialogView, DesktopEndpointPromptView } from ${JSON.stringify(resolve(rendererSrcDir, "windows/dialog/DesktopDialogViews.tsx"))};
    import { DesktopForceUpdateView } from ${JSON.stringify(resolve(rendererSrcDir, "windows/dialog/DesktopForceUpdateView.tsx"))};

    function Harness() {
      const [state, setState] = useState(window.__initialDialogState);
      useEffect(() => {
        window.__pushDialogState = (next) => setState(next);
      }, []);
      const onAction = useCallback((action) => window.__dialogActions.push(action), []);
      const onSetHeight = useCallback((height) => window.__dialogHeights.push(height), []);
      if (state.kind === "about") {
        return createElement(DesktopAboutDialogView, { state, onAction });
      }
      if (state.kind === "endpoint-prompt") {
        return createElement(DesktopEndpointPromptView, { state, onAction });
      }
      return createElement(DesktopForceUpdateView, { state, onAction, onSetHeight });
    }
    createRoot(document.getElementById("root")).render(createElement(Harness));
  `;

  const { outputFiles } = await build({
    stdin: {
      contents: entrySource,
      resolveDir: desktopRoot,
      loader: "tsx",
    },
    bundle: true,
    write: false,
    platform: "browser",
    jsx: "automatic",
    alias: {
      "@": uiSrcDir,
    },
    loader: {
      ".svg": "dataurl",
    },
  });

  const browser = await chromium.launch();
  t.after(() => browser.close());

  async function mountDialog(initialState) {
    const page = await browser.newPage({ viewport: { width: 520, height: 360 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(
      '<!doctype html><html><head><style>[data-slot="progress"]{height:6px;display:flex;width:100%;}[data-slot="progress-indicator"]{height:100%;}</style></head><body><div id="root"></div></body></html>',
    );
    await page.evaluate((state) => {
      window.__initialDialogState = state;
      window.__dialogActions = [];
      window.__dialogHeights = [];
    }, initialState);
    await page.addScriptTag({ content: outputFiles[0].text });
    return { page, errors };
  }

  await t.test("About dialog renders themed Button and closes on click and Escape", async () => {
    const { page, errors } = await mountDialog({
      kind: "about",
      locale: "zh-CN",
      applicationName: "LCode Desktop App",
      appVersion: "5.4.0",
      versionLabel: "版本",
      copyright: "版权所有 © 2026 LCode。",
      optimizationLine: "已针对 Apple Silicon 优化。",
      okButtonLabel: "确定",
    });
    try {
      const okButton = page.getByRole("button", { name: "确定" });
      await okButton.waitFor();
      assert.equal(await okButton.getAttribute("data-slot"), "button");
      assert.match(await page.getByRole("heading").innerText(), /LCode Desktop App/);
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
  });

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
