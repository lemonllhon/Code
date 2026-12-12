import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "Boolean thinking preset only changes the selected API model after saving",
  { timeout: 90000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(15000);
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/model-provider-settings.html`);
    const editor = page.getByRole("dialog", { name: "编辑模型配置", exact: true });
    const openEditor = async () => {
      await page
        .getByText("uncertain-model", { exact: true })
        .locator("../..")
        .getByRole("button", { name: "编辑模型" })
        .click();
      await editor.locator("[data-model-advanced-trigger]").click();
    };
    const preset = editor.getByRole("button", { name: "填入布尔 thinking 映射", exact: true });
    const textarea = editor.locator("[data-model-json-slot] textarea");
    const readModels = async () =>
      JSON.parse(await page.getByTestId("fixture-configuration").textContent()).models;
    await openEditor();
    const source = editor.locator("[data-reasoning-source]");
    await source.filter({ hasText: "全局默认" }).waitFor();
    assert.match(await source.innerText(), /全局默认/);
    const before = await readModels();
    await preset.click();
    await source.filter({ hasText: "个人配置" }).waitFor();
    assert.match(await source.innerText(), /个人配置/);
    assert.match(await source.innerText(), /reasoning_effort/);
    const map = await textarea.inputValue();
    assert.match(map, /"thinking": false/);
    assert.match(map, /"thinking": true, "reasoning_effort": reasoningLevel/);
    assert.equal(await page.getByTestId("fixture-mutations").textContent(), "0");
    assert.equal(await page.getByTestId("fixture-started").textContent(), "0");
    await editor.getByRole("button", { name: "取消", exact: true }).click();
    await editor.waitFor({ state: "detached" });
    assert.deepEqual(await readModels(), before);

    await openEditor();
    await preset.click();
    await editor.getByRole("button", { name: "保存", exact: true }).click();
    await editor.waitFor({ state: "detached" });
    await page.waitForFunction((expectedMap) => {
      const text = document.querySelector('[data-testid="fixture-configuration"]')?.textContent;
      return (
        text &&
        JSON.parse(text).models.find((model) => model.id === "uncertain-model")
          ?.personalReasoningMap === expectedMap
      );
    }, map);
    assert.deepEqual(
      await readModels(),
      before.map((model) =>
        model.id === "uncertain-model" ? { ...model, personalReasoningMap: map } : model,
      ),
    );
    await openEditor();
    assert.equal(await textarea.inputValue(), map);
    assert.ok(await editor.evaluate((node) => node.scrollWidth <= node.clientWidth));
  },
);

test(
  "model sync preserves configuration on local errors and only disables confirmed invalid models",
  { timeout: 120_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      for (const localError of [true, false]) {
        await t.test(
          `${width}px ${localError ? "local configuration error" : "upstream results"}`,
          async () => {
            const page = await browser.newPage({ viewport: { width, height: 844 } });
            page.setDefaultTimeout(15_000);
            const errors = [];
            page.on("pageerror", (error) => errors.push(error.message));
            try {
              await page.goto(
                `http://127.0.0.1:${port}/test/fixtures/model-provider-settings.html${localError ? "?localProbeError=1" : ""}`,
              );
              if (width === 390) {
                await page.getByLabel("Language", { exact: true }).selectOption("en-US");
                await page.getByLabel("Theme", { exact: true }).selectOption("zai-light");
              }
              const configuration = page.getByTestId("fixture-configuration");
              await page.waitForFunction(
                () =>
                  JSON.parse(
                    document.querySelector('[data-testid="fixture-configuration"]').textContent,
                  ).models.length > 0,
              );
              const before = JSON.parse(await configuration.textContent());
              await page
                .getByRole("button", {
                  name: width === 390 ? "Sync models" : "同步模型",
                  exact: true,
                })
                .click();
              const dialog = page.getByTestId("model-provider-sync-models-dialog");
              assert.match(
                await dialog.textContent(),
                width === 390
                  ? /other errors preserve their enabled state/
                  : /其他错误保留原启用状态/,
              );
              await dialog.getByText("remote-a", { exact: true }).waitFor();
              await dialog.getByRole("button", { name: /检测并添加|Check and add/ }).click();
              await page.waitForFunction(() => {
                const button = document.querySelector(
                  '[data-testid="model-provider-sync-models-dialog"] button[data-slot="button"]',
                );
                const text =
                  document.querySelector('[data-testid="model-provider-sync-models-dialog"]')
                    ?.textContent ?? "";
                return button && !button.disabled && /检测失败|Check failed/.test(text);
              });
              const after = JSON.parse(await configuration.textContent());
              if (localError) {
                assert.deepEqual(after, before);
                assert.match(
                  await dialog.textContent(),
                  /Fixture local proxy configuration unavailable/,
                );
                assert.doesNotMatch(
                  await page.getByTestId("fixture-log").textContent(),
                  /persist #/,
                );
              } else {
                const models = new Map(after.models.map((model) => [model.id, model]));
                assert.equal(models.get("invalid-model").enabled, false);
                assert.equal(models.get("uncertain-model").enabled, true);
                assert.equal(models.get("disabled-a").enabled, true);
                assert.ok(models.has("remote-a"));
                assert.equal(models.has("bad-model"), false);
                assert.equal(models.has("throws-model"), false);
                assert.equal(models.get("local-only").contextWindow, 65_536);
              }
              await page.keyboard.press("Escape");
              await dialog.waitFor({ state: "detached" });
              await page.getByRole("button", { name: "Reload configuration", exact: true }).click();
              await page.waitForFunction(() =>
                document
                  .querySelector('[data-testid="fixture-log"]')
                  ?.textContent.includes("reload"),
              );
              assert.deepEqual(JSON.parse(await configuration.textContent()), after);
              assert.deepEqual(errors, []);
            } finally {
              await page.close();
            }
          },
        );
      }
    }
  },
);

test(
  "model settings fill the declared limit and show a measured bracket on desktop and mobile",
  { timeout: 100_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      await t.test(`${width}px`, async () => {
        const page = await browser.newPage({ viewport: { width, height: 844 } });
        page.setDefaultTimeout(15_000);
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        try {
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/model-provider-settings.html?outputTokenDiscovery=1`,
          );
          await page
            .getByText("local-only", { exact: true })
            .locator("../..")
            .getByRole("button", { name: "编辑模型" })
            .click();
          const existing = page.getByRole("dialog");
          await existing.getByText(/目录声明.*131,?072/).waitFor();
          assert.equal(
            await existing.getByRole("textbox", { name: "最大输出 Token" }).inputValue(),
            "4096",
          );
          await existing.getByRole("button", { name: "实测范围" }).click();
          await existing.getByText(/实测接受.*8,?192.*拒绝.*9,?216/).waitFor();
          assert.equal(
            await existing.getByRole("textbox", { name: "最大输出 Token" }).inputValue(),
            "4096",
          );
          await page.keyboard.press("Escape");
          await existing.waitFor({ state: "detached" });

          await page.getByTestId("model-provider-add-model-button").click();
          const editor = page.getByTestId("model-provider-add-model-dialog");
          await editor.locator('input[type="text"]').first().fill("remote-a");
          await editor.getByText(/目录声明.*131,?072/).waitFor();
          const output = editor.getByRole("textbox", { name: "最大输出 Token" });
          assert.equal(await output.inputValue(), "131072");
          await editor.locator('input[type="text"]').first().fill("remote-b");
          await editor.getByText("目录未提供输出上限").waitFor();
          await editor.getByRole("button", { name: "实测范围" }).click();
          await editor
            .getByText(/实测接受.*8,?192.*拒绝.*9,?216/)
            .waitFor({ timeout: 5_000 })
            .catch(async (error) => {
              t.diagnostic(
                JSON.stringify({
                  status: await editor.getByRole("status").allTextContents(),
                  errors,
                }),
              );
              throw error;
            });
          await editor.getByRole("button", { name: "采用此值" }).click();
          assert.equal(await output.inputValue(), "8192");
          await editor.getByRole("button", { name: "保存", exact: true }).click();
          await editor.waitFor({ state: "detached" });
          await page.waitForFunction(() => {
            const value = document.querySelector(
              '[data-testid="fixture-configuration"]',
            )?.textContent;
            return (
              value &&
              JSON.parse(value).models.some(
                (model) => model.id === "remote-b" && model.maxOutputTokens === 8192,
              )
            );
          });
          assert.deepEqual(errors, []);
        } finally {
          await page.close();
        }
      });
    }
  },
);
