import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "help starts with suggestions and hides docs and community",
  { timeout: 240_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage();
    page.setDefaultTimeout(10_000);

    for (const [locale, help, suggestion, docs, community, resourceManager, update, about] of [
      ["zh-CN", "帮助", "优化建议", "产品文档", "用户社群", "资源管理器", "检查更新", "关于 LCode"],
      [
        "en-US",
        "Help",
        "Suggest an improvement",
        "Product docs",
        "User community",
        "Resource manager",
        "Check for updates",
        "About LCode",
      ],
    ]) {
      for (const platform of ["desktop", "web"]) {
        await t.test(`${locale} ${platform}`, async () => {
          const query = new URLSearchParams({ locale, platform });
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/workspace-help-menu.html?${query}`,
          );
          await page.getByRole("button", { name: help, exact: true }).click();
          const menu = page.getByRole("menu");
          await menu.waitFor();
          for (const name of [docs, community]) {
            assert.equal(await menu.getByRole("menuitem", { name, exact: true }).count(), 0, name);
          }

          const flavor = await page.locator("main").getAttribute("data-product-flavor");
          const items =
            platform === "desktop"
              ? [
                  suggestion,
                  "",
                  resourceManager,
                  ...(flavor === "production" ? [update] : []),
                  about,
                ]
              : [suggestion];
          // 连同分隔线一起核对，防止建议落在资源管理器下方或 Web 留下空横线。
          assert.deepEqual(
            await menu.locator('[role="menuitem"], [role="separator"]').allTextContents(),
            items,
          );
          await page.keyboard.press("Escape");
          await menu.waitFor({ state: "hidden" });
        });
      }
    }
  },
);

test(
  "help submits suggestions independently of session diagnostics",
  { timeout: 180_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const [width, locale, platform, help, suggestion, submit, tickets, report] of [
      [1280, "zh-CN", "desktop", "帮助", "优化建议", "提交建议", "我的反馈", "提交反馈"],
      [
        320,
        "en-US",
        "web",
        "Help",
        "Suggest an improvement",
        "Submit suggestion",
        "My feedback",
        "Submit feedback",
      ],
    ]) {
      await t.test(`${locale} ${platform} ${width}px`, async (scenario) => {
        const desktop = platform === "desktop";
        const page = await browser.newPage({
          viewport: { width, height: 844 },
          isMobile: !desktop,
          hasTouch: !desktop,
        });
        scenario.after(() => page.close());
        page.setDefaultTimeout(12_000);
        page.setDefaultNavigationTimeout(45_000);
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.message));
        const activate = (node) => (desktop ? node.click() : node.tap());
        const button = (name) => page.getByRole("button", { name, exact: true });
        const open = async () => {
          await activate(button(help));
          await activate(page.getByTestId("workspace-help-menu-suggestion"));
          await page.getByRole("menu").waitFor({ state: "hidden" });
        };
        const dialog = page.getByRole("dialog");
        const description = dialog.locator("textarea");
        const logs = page.getByTestId("feedback-logs-opt-in");
        const query = new URLSearchParams({ locale, help: platform });
        await page.goto(`http://127.0.0.1:${port}/test/fixtures/feedback-center.html?${query}`);
        await open();
        await page.getByRole("dialog", { name: suggestion, exact: true }).waitFor();
        assert.equal(await dialog.count(), 1);
        assert.equal(await logs.count(), 0);
        const privacy = dialog.getByText(/GitHub.*(公开|publicly)/u);
        await privacy.waitFor();
        assert.match(await privacy.innerText(), /不会上传诊断日志|No diagnostic logs/u);
        assert.equal(
          await description.getAttribute("aria-describedby"),
          await privacy.getAttribute("id"),
        );
        if (!desktop)
          assert.equal(
            await description.evaluate((field) => field === document.activeElement),
            false,
          );
        await description.fill("   ");
        assert.equal(await button(submit).isDisabled(), true);
        assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth));
        if (!desktop) {
          assert.ok(
            await description.evaluate(
              (field) => parseFloat(getComputedStyle(field).fontSize) >= 16,
            ),
          );
        }

        const title = "Keep the sidebar width";
        const contact = "feedback@example.invalid";
        const fakeToken = ["ghp", "abcdefghijklmnopqrstuvwxyz123456"].join("_");
        if (desktop) {
          await dialog.locator('input[type="text"]').fill(contact);
          // 仅选择合成测试页面上的按钮截图，附件上传与外链均由内存桩接收。
          await dialog.locator('input[type="file"]').setInputFiles({
            name: "example.png",
            mimeType: "image/png",
            buffer: await button(submit).screenshot(),
          });
          await dialog.getByAltText("example.png").waitFor();
        }
        await description.fill(`${title}\n${fakeToken}`);
        await activate(page.getByTestId("feedback-open-github"));
        const link = new URL(
          await page.evaluate(() => globalThis.__feedbackFixture.openedUrls.at(-1)),
        );
        assert.equal(link.pathname, "/lemon-casino/LemonCode/issues/new");
        assert.equal(link.searchParams.get("title"), "[Feature] " + title);
        assert.match(link.searchParams.get("body"), /^### 优化建议/u);
        const decoded = [...link.searchParams.values()].join(" ");
        assert.ok(!decoded.includes(fakeToken) && !decoded.includes(contact));
        assert.doesNotMatch(
          decoded,
          /unrelated-model|unrelated-display|fixture\/unrelated|Severity:|Module:|Model:/,
        );
        assert.deepEqual(
          await page.evaluate(() => globalThis.__feedbackFixture.submissionSteps),
          [],
        );

        const text = `\n${title}\nRemember it after reopening a project.`;
        await description.fill(text);
        await activate(button(tickets));
        await activate(dialog.locator("[data-feedback-back-to-submit]"));
        assert.equal(await description.inputValue(), text);
        if (desktop) {
          assert.equal(await dialog.getByAltText("example.png").count(), 1);
          await page.evaluate(() => {
            globalThis.__feedbackFixture.failNextCreate = true;
          });
          await activate(button(submit));
          await dialog
            .getByRole("alert")
            .filter({ hasText: "Fixture temporarily offline" })
            .waitFor();
          assert.equal(await description.inputValue(), text);
          assert.equal(await dialog.getByAltText("example.png").count(), 1);
        }
        await activate(button(submit));
        if (desktop) {
          await dialog.waitFor({ state: "hidden" });
          await open();
          await activate(button(tickets));
        }
        await dialog.getByText("#130", { exact: true }).waitFor();
        await dialog.getByText(title, { exact: true }).waitFor();
        await dialog
          .getByRole("listitem")
          .filter({ hasText: title })
          .getByTestId("feedback-suggestion-tag")
          .waitFor();
        const { created, submissionSteps } = await page.evaluate(() => {
          const { created, submissionSteps } = globalThis.__feedbackFixture;
          return { created, submissionSteps };
        });
        assert.deepEqual(
          submissionSteps,
          desktop ? ["create", "create", "#130/image/example.png"] : ["create"],
        );
        assert.equal(created.length, 1);
        assert.equal(created[0].type, "feature");
        assert.equal(created[0].title, title);
        assert.equal(created[0].description, text.trim());
        assert.equal(created[0].contact, desktop ? contact : undefined);
        assert.equal(created[0].module, undefined);
        assert.equal(created[0].severity, undefined);
        assert.deepEqual(created[0].device, {
          appVersion: "6.6.32",
          osPlatform: "win32",
          osArch: "x64",
        });
        assert.doesNotMatch(
          JSON.stringify(created),
          /unrelated-model|unrelated-display|fixture\/unrelated/,
        );

        // 普通反馈仍是 bug，并恢复默认日志选项与活动模型。
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await page.evaluate(() => globalThis.__feedbackFixture.openSubmit());
        await logs.waitFor();
        assert.equal(await logs.getAttribute("aria-checked"), "true");
        assert.equal(await description.inputValue(), "");
        await description.fill("Fixture issue");
        await activate(logs);
        await activate(button(report));
        await page.waitForFunction(() => globalThis.__feedbackFixture.created.length === 2);
        const bug = await page.evaluate(() => globalThis.__feedbackFixture.created[1]);
        assert.equal(bug.type, "bug");
        if (desktop) assert.equal(bug.device.agentModel, "unrelated-model");
        assert.deepEqual(errors, []);
      });
    }
  },
);
