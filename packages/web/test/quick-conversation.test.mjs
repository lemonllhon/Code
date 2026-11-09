import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";
import {
  assertQuickComposerBottom,
  wakeQuickConversation,
} from "./quick-conversation-layout-cases.mjs";

test("快捷对话共享真实 Composer、附件和 Controller 状态", { timeout: 180_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const url = `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?quick&existing`;

  await t.test("新建和已有会话均移除整条宠物入口栏且无占位", async () => {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 800 });
      for (const existing of [false, true]) {
        for (const english of [false, true]) {
          const target = new URL(url);
          if (!existing) target.searchParams.delete("existing");
          target.searchParams.set("theme", english ? "zai-light" : "zai-dark");
          if (english) target.searchParams.set("english", "");
          await page.goto(target.href);
          const editor = page.getByTestId("v4-composer-input");
          await editor.waitFor();
          assert.equal(
            await page
              .locator(
                '[data-testid="conversation-pet-bar"], [data-testid="pet-runway-controls"], [data-testid="desktop-pet-toggle"], [data-testid="pet-market-open"], [data-testid="quick-conversation-open"], [data-testid="pet-runway"]',
              )
              .count(),
            0,
            "整栏和按钮必须从 DOM 删除，不能隐藏后保留占位",
          );
          const home = page.locator('[data-quick-conversation-home="true"]');
          const geometry = await home.evaluate((node) => {
            const dock = node.parentElement;
            return { gap: node.getBoundingClientRect().top - dock.getBoundingClientRect().top };
          });
          assert.ok(geometry.gap < 2, "输入区上方不能保留操作栏高度");
          await editor.fill("直接发送");
          await page.getByTestId("v4-composer-send").click();
          await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
          assert.equal(await page.evaluate(() => globalThis.__sendFixture.calls.length), 1);
        }
      }
    }
  });

  for (const width of [1280, 390]) {
    await t.test(`${width}px 打开关闭不重挂输入区，Enter 发送一次`, async () => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(url);
      const editor = page.getByTestId("v4-composer-input");
      await editor.fill("移动前的草稿");
      await editor.evaluate((node) => {
        globalThis.__quickEditor = node;
      });
      await wakeQuickConversation(page);
      const dialog = page.getByTestId("quick-conversation-dialog");
      await dialog.waitFor();
      assert.equal(await editor.evaluate((node) => node === globalThis.__quickEditor), true);
      assert.equal(await page.getByTestId("v4-composer-input").count(), 1);
      assert.equal(await editor.innerText(), "移动前的草稿");
      await page.getByTestId("quick-conversation-full").click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await editor.evaluate((node) => node === globalThis.__quickEditor), true);
      await wakeQuickConversation(page);
      await editor.press("Enter");
      await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
      await page.waitForFunction(
        () => !document.querySelector('[data-testid="v4-composer-input"]')?.textContent?.trim(),
      );
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
    });
  }

  await t.test("CF 远控隐藏宠物与快捷入口，Composer 照常发送", async () => {
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(url + "&remoteControl");
      await page.getByTestId("v4-composer-input").fill("远控直接发送");
      assert.equal(await page.getByTestId("conversation-pet-bar").count(), 0);
      assert.equal(await page.getByTestId("quick-conversation-open").count(), 0);
      assert.equal(await page.getByTestId("pet-market-open").count(), 0);
      assert.equal(await page.getByTestId("pet-runway").count(), 0);
      await page.getByTestId("v4-composer-send").click();
      await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
    }
    await page.goto(url + "&petDisplaySettings&remoteControl");
    await page.getByTestId("v4-composer-input").waitFor();
    assert.equal(await page.getByTestId("pet-settings").count(), 0);
  });

  await t.test("低高度 Mini 的长回复独立滚动，多行输入保持贴底", async () => {
    await page.setViewportSize({ width: 390, height: 420 });
    await page.goto(url);
    await wakeQuickConversation(page);
    await page.evaluate(() => globalThis.__sendFixture.reply("长回复内容。".repeat(600)));
    await page.getByTestId("quick-conversation-reply").waitFor();
    await page.getByTestId("v4-composer-input").fill("多行草稿\n第二行\n第三行\n第四行");
    await assertQuickComposerBottom(page, "quick-conversation-dialog");
    assert.equal(await page.evaluate(() => globalThis.__sendFixture.calls.length), 0);
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  await t.test("Mini drop 形成草稿附件，关闭后保留，按钮发送携带 ref", async () => {
    await page.goto(url);
    await wakeQuickConversation(page);
    await page.getByTestId("quick-conversation-dialog").evaluate((node) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(["hello"], "给宠物的文件.txt", { type: "text/plain" }));
      node.dispatchEvent(
        new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
      node.dispatchEvent(
        new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
    });
    await page
      .getByTestId("quick-conversation-dialog")
      .getByText("给宠物的文件.txt", { exact: true })
      .waitFor();
    assert.equal(await page.evaluate(() => globalThis.__sendFixture.calls.length), 0);
    await page.getByTestId("quick-conversation-full").click();
    await page.getByText("给宠物的文件.txt", { exact: true }).waitFor();
    await wakeQuickConversation(page);
    await page.getByTestId("v4-composer-input").fill("请读取这个文件");
    await page.getByTestId("v4-composer-send").click();
    await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
    const call = await page.evaluate(() => globalThis.__sendFixture.calls[0]);
    assert.equal(call.options.attachments[0].fileName, "给宠物的文件.txt");
  });

  await t.test("Controller 状态更新、离线隔离、失败重试与明确导航", async () => {
    await page.goto(url);
    await wakeQuickConversation(page);
    const activity = page.getByTestId("quick-conversation-activity");
    await activity.getByText("需要输入", { exact: true }).waitFor();
    assert.equal(await activity.getByTestId("quick-task-offline").isDisabled(), true);
    await page.evaluate(() => globalThis.__quickFixture.update("waiting", "running"));
    await activity.getByTestId("quick-task-waiting").getByText("运行中", { exact: true }).waitFor();
    await page.evaluate(() => globalThis.__quickFixture.failNext());
    await activity.getByRole("alert").waitFor();
    await activity.getByRole("button", { name: "重试", exact: true }).click();
    await activity.getByTestId("quick-task-waiting").waitFor();
    await activity.getByTestId("quick-task-waiting").click();
    await page.getByTestId("quick-conversation-dialog").waitFor({ state: "hidden" });
    assert.equal(await page.getByTestId("session-list").textContent(), "waiting");
  });
  await t.test("Escape 只关闭 Mini，新建草稿不发送", async () => {
    await page.goto(url);
    await wakeQuickConversation(page);
    await page.getByTestId("v4-composer-input").fill("保留草稿");
    await page.keyboard.press("Escape");
    await page.getByTestId("quick-conversation-dialog").waitFor({ state: "hidden" });
    assert.equal(await page.getByTestId("v4-composer-input").innerText(), "保留草稿");
    assert.equal(await page.evaluate(() => globalThis.__sendFixture.stops), 0);
    await wakeQuickConversation(page);
    await page.getByRole("button", { name: "新对话", exact: true }).click();
    assert.equal(await page.getByTestId("session-list").textContent(), "");
    assert.equal(await page.evaluate(() => globalThis.__sendFixture.calls.length), 0);
  });
  await t.test("首发 accepted 后回完整会话，失败保留草稿，等待结果期间不重复发送", async () => {
    await page.goto(url.replace("&existing", ""));
    await wakeQuickConversation(page);
    await page.getByTestId("v4-composer-input").fill("第一条消息");
    await page.getByTestId("v4-composer-send").click();
    await page.getByTestId("quick-conversation-dialog").waitFor({ state: "hidden" });
    assert.equal(await page.getByTestId("session-list").textContent(), "created-session");
    await page.goto(url);
    await wakeQuickConversation(page);
    await page.evaluate(() => {
      globalThis.__sendFixture.fail = true;
    });
    const editor = page.getByTestId("v4-composer-input");
    await editor.fill("失败保留");
    await editor.press("Enter");
    await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 1);
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="v4-composer-send"]').disabled,
    );
    assert.equal(await editor.innerText(), "失败保留");
    await page.evaluate(() => {
      Object.assign(globalThis.__sendFixture, { fail: false, hold: true });
    });
    await editor.press("Enter");
    await page.waitForFunction(() => globalThis.__sendFixture.calls.length === 2);
    await editor.fill("等待期间的新输入");
    await editor.press("Enter");
    assert.equal(await page.evaluate(() => globalThis.__sendFixture.calls.length), 2);
    await page.evaluate(() => globalThis.__sendFixture.release());
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="v4-composer-send"]').disabled,
    );
    assert.equal((await editor.innerText()).trim(), "等待期间的新输入");
  });
  await t.test("目标被外部导航改变后关闭 Mini，不自动投递草稿", async () => {
    await page.goto(url);
    await wakeQuickConversation(page);
    await page.evaluate(() => globalThis.__sendFixture.selectSession("another-session"));
    await page.getByTestId("quick-conversation-dialog").waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => globalThis.__sendFixture.calls.length), 0);
  });
  for (const width of [1280, 390]) {
    for (const english of [false, true]) {
      await t.test(`${width}px ${english ? "英文浅色" : "中文深色"} 回复预览和布局`, async () => {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(
          `${url}&theme=${english ? "zai-light" : "zai-dark"}${english ? "&english" : ""}`,
        );
        await wakeQuickConversation(page);
        await page.evaluate(() =>
          globalThis.__sendFixture.reply("**已收到文件**\n\n这是当前会话的回复。"),
        );
        await page
          .getByTestId("quick-conversation-reply")
          .getByText("已收到文件", { exact: true })
          .waitFor();
        const dialog = page.getByTestId("quick-conversation-dialog");
        await assertQuickComposerBottom(page, "quick-conversation-dialog");
        const box = await dialog.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width);
        assert.ok(box.y >= 0 && box.y + box.height <= 800);
        if (process.env.LCODE_TEST_ARTIFACT_DIR) {
          await mkdir(process.env.LCODE_TEST_ARTIFACT_DIR, { recursive: true });
          await page.screenshot({
            path: join(
              process.env.LCODE_TEST_ARTIFACT_DIR,
              `quick-${width}-${english ? "light-en" : "dark-zh"}.png`,
            ),
          });
        }
      });
    }
  }
  assert.deepEqual(errors, []);
});
