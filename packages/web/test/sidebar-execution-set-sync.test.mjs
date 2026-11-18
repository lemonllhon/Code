import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "many repositories stay in a name preview without pushing chats down",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    await mkdir(".artifacts/sidebar-workset-preview", { recursive: true });
    for (const mobile of [false, true]) {
      const context = await browser.newContext({
        viewport: { width: mobile ? 390 : 1280, height: 844 },
        isMobile: mobile,
        hasTouch: mobile,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html?sets&child-sorting&many-set-repositories${mobile ? "&english&theme=zai-light" : ""}`,
      );
      const set = page.getByTestId("sidebar-execution-set").filter({ hasText: "前后端登录联调" });
      const name = set.getByRole("button", { name: "前后端登录联调", exact: true });
      await name.waitFor();
      if ((await name.getAttribute("aria-expanded")) !== "true") await name.click();
      // 避免点击的鼠标位置成为本场景的 hover 输入；先核对默认布局。
      await page.mouse.move(1200, 800);
      const child = page.getByText("协作工作集子会话", { exact: true });
      await child.waitFor();
      await page.evaluate(() => document.fonts.ready);
      await child.scrollIntoViewIfNeeded();
      const before = await child.boundingBox();
      const header = await set.boundingBox();
      assert.ok(before.y - header.y < 160, "chats follow the title even with 20 repositories");
      assert.equal(await page.getByTestId("execution-set-directories").count(), 0);
      await page.screenshot({
        path: `.artifacts/sidebar-workset-preview/chats-${mobile ? "mobile" : "desktop"}.png`,
      });
      if (mobile) {
        await set.getByRole("button", { name: "More actions", exact: true }).tap();
        await page
          .getByRole("menuitem", { name: "View collaboration directories", exact: true })
          .tap();
      } else {
        await page.getByRole("textbox").first().focus();
        await name.hover();
      }
      const preview = page.getByTestId("execution-set-directories");
      await preview.waitFor();
      assert.equal(await preview.getByTestId("execution-set-repository").count(), 20);
      assert.ok(
        Math.abs((await child.boundingBox()).y - before.y) <= 2,
        "preview does not reflow chats",
      );
      assert.equal(await name.getAttribute("aria-expanded"), "true");
      if (!mobile)
        assert.equal(
          await page
            .getByRole("textbox")
            .first()
            .evaluate((element) => element === document.activeElement),
          true,
          "hover preserves the editor focus",
        );
      const bounds = await preview.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= (mobile ? 391 : 1281));
      assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 845);
      assert.equal(
        await preview.evaluate((element) => element.scrollHeight > element.clientHeight),
        true,
      );
      const last = preview.getByTestId("execution-set-repository").last();
      if (!mobile) await preview.hover();
      await last.scrollIntoViewIfNeeded();
      if (!mobile) await last.hover();
      await preview.waitFor();
      assert.match(await last.innerText(), /member-20/);
      await page.screenshot({
        path: `.artifacts/sidebar-workset-preview/preview-${mobile ? "mobile" : "desktop"}.png`,
      });
      if (!mobile) {
        await page.mouse.move(1200, 800);
        await preview.waitFor({ state: "detached" });
        assert.ok(Math.abs((await child.boundingBox()).y - before.y) <= 2);
      }
      await page.keyboard.press("Escape");
      await preview.waitFor({ state: "detached" });
      // 收起会话后，键盘或触屏仍能查看相同仓库，不改写会话展开偏好。
      await name.focus();
      await page.keyboard.press("Enter");
      await child.waitFor({ state: "hidden" });
      const more = set.getByRole("button", {
        name: mobile ? "More actions" : "更多操作",
        exact: true,
      });
      await more.focus();
      await page.keyboard.press("Enter");
      await page
        .getByRole("menuitem", {
          name: mobile ? "View collaboration directories" : "查看协作目录",
          exact: true,
        })
        .click();
      await preview.waitFor();
      assert.equal(await name.getAttribute("aria-expanded"), "false");
      await page.keyboard.press("Escape");
      await preview.waitFor({ state: "detached" });
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("aria-label") === "前后端登录联调",
      );
      await more.click();
      await page
        .getByRole("menuitem", {
          name: mobile ? "View collaboration directories" : "查看协作目录",
          exact: true,
        })
        .click();
      await preview.waitFor();
      const outside = mobile
        ? page.getByRole("button", { name: "远程登录联调", exact: true })
        : page.getByRole("textbox").first();
      if (mobile) await outside.tap();
      else await outside.click();
      await preview.waitFor({ state: "detached" });
      assert.equal(
        await outside.evaluate((element) => element === document.activeElement),
        true,
        "outside click keeps the user's new focus",
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      assert.equal(
        await page.evaluate(() =>
          globalThis.__sidebarOrganization.calls.some(({ method }) =>
            /^(create|delete|archive|rename|retry|apply)/i.test(method),
          ),
        ),
        false,
      );
      assert.deepEqual(errors, []);
      await context.close();
    }
  },
);

test(
  "project additions keep old chats available and expose recoverable preparation on desktop and mobile",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [1280, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html?sets${width === 390 ? "&english&theme=zai-light" : ""}`,
      );
      const set = page.getByTestId("sidebar-execution-set").filter({ hasText: "前后端登录联调" });
      const open = set.getByRole("button", { name: "前后端登录联调", exact: true });
      await open.waitFor();
      if ((await open.getAttribute("aria-expanded")) !== "true") await open.click();
      await set
        .getByRole("button", { name: width === 390 ? "More actions" : "更多操作", exact: true })
        .click();
      await page
        .getByRole("menuitem", {
          name: width === 390 ? "View collaboration directories" : "查看协作目录",
          exact: true,
        })
        .click();
      await page.evaluate(() => globalThis.__sidebarOrganization.updateExecutionSetProject());
      const edge = page.getByTestId("execution-set-repository").filter({ hasText: "edgetunnel" });
      await edge.waitFor();
      await edge.getByTestId("sidebar-source-error").hover();
      await page
        .getByRole("tooltip")
        .filter({ hasText: "/fixture/edgetunnel: dependency preparation failed" })
        .waitFor();
      await page.mouse.move(width - 10, 880);
      await set
        .getByRole("button", { name: width === 390 ? "More actions" : "更多操作", exact: true })
        .click();
      await page
        .getByRole("menuitem", {
          name: width === 390 ? "Continue preparing collaboration set" : "继续准备工作集",
          exact: true,
        })
        .click();
      await page.waitForFunction(
        () =>
          globalThis.__sidebarOrganization.executionSets()[0].projectContext.members.length === 3,
      );
      assert.equal(await edge.getByRole("button").first().isEnabled(), true);
      assert.equal(
        await page
          .locator('[role="dialog"]:not([data-testid="execution-set-directories"])')
          .count(),
        0,
        "successful synchronization needs no confirmation",
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      const snapshot = await page.evaluate(
        () => globalThis.__sidebarOrganization.executionSets()[0],
      );
      assert.equal(snapshot.projectUpdate, undefined);
      assert.equal(snapshot.sessions[0].status, "attached");
      assert.equal(snapshot.repositories.length, 3);
      assert.deepEqual(
        snapshot.repositories.slice(0, 2).map((r) => r.bindingId),
        ["5".repeat(32), "6".repeat(32)],
      );
      if (process.env.LCODE_TEST_ARTIFACT_DIR) {
        await mkdir(process.env.LCODE_TEST_ARTIFACT_DIR, { recursive: true });
        await page.screenshot({
          path: join(process.env.LCODE_TEST_ARTIFACT_DIR, `project-sync-${width}.png`),
          fullPage: true,
        });
      }
      await context.close();
    }
  },
);
