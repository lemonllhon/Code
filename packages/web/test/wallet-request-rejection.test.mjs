import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "wallet refusal explains channel rejection and opens existing settings on desktop and mobile",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const [width, locale, theme] of [
      [1280, "zh-CN", "dark"],
      [390, "en-US", "light"],
    ]) {
      const page = await browser.newPage({ viewport: { width, height: 850 } });
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/wallet-request-rejection.html?locale=${locale}&theme=${theme}`,
        { timeout: 60000 },
      );
      const banner = page.getByTestId("chat-error-banner");
      const hint =
        locale === "zh-CN" ? "供应商拒绝了当前请求" : "The provider rejected this request";
      const settingsLabel = locale === "zh-CN" ? "配置" : "Set";
      for (const mode of ["structured", "legacy", "bare", "code"]) {
        await page.getByRole("button", { name: mode, exact: true }).click();
        await banner.getByText(hint, { exact: false }).waitFor();
        assert.ok(
          await banner
            .getByText(hint, { exact: false })
            .evaluate((node) => node.scrollWidth <= node.clientWidth),
        );
        const textBounds = await banner.getByText(hint, { exact: false }).boundingBox();
        const bannerBounds = await banner.boundingBox();
        if (width < 600)
          assert.ok(
            textBounds.width >= bannerBounds.width * 0.75,
            "actions must not squeeze the message into a narrow column",
          );
        await banner.getByRole("button", { name: settingsLabel, exact: true }).click();
      }
      assert.equal(await page.getByTestId("settings-opened").textContent(), "4");
      await banner
        .getByRole("button", { name: locale === "zh-CN" ? "展开详情" : "Show details" })
        .click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("request=fixture-request", { exact: false }).waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await banner
        .getByRole("button", { name: locale === "zh-CN" ? "复制" : "Copy", exact: true })
        .click();
      await page
        .getByTestId("copied-error")
        .getByText("wallet_request_not_supported", { exact: false })
        .waitFor({ state: "attached" });
      assert.ok(
        (await page.getByTestId("copied-error").textContent()).includes("request=fixture-request"),
      );
      await mkdir(".tmp/wallet-request-ui", { recursive: true });
      await page.screenshot({
        path: `.tmp/wallet-request-ui/${width}-${locale}.png`,
        fullPage: true,
      });
      await page.getByRole("button", { name: "readonly", exact: true }).click();
      await banner.getByText(hint, { exact: false }).waitFor();
      assert.equal(
        await banner.getByRole("button", { name: settingsLabel, exact: true }).count(),
        0,
      );
      await page.getByRole("button", { name: "unknown", exact: true }).click();
      await banner
        .getByText("Documentation: wallet_request_not_supported", { exact: true })
        .waitFor();
      assert.equal(
        await banner.getByRole("button", { name: settingsLabel, exact: true }).count(),
        0,
      );
      await page.getByRole("button", { name: "reasoning", exact: true }).click();
      await banner
        .getByText(locale === "zh-CN" ? /gpt-6\.3-astra.*「高」/ : /gpt-6\.3-astra.*High/)
        .waitFor();
      assert.deepEqual(errors, []);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.close();
    }
  },
);
