import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("task assignments in the conversation composer", { timeout: 180_000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  for (const width of [1280, 320]) {
    await t.test(String(width), async () => {
      const page = await browser.newPage({
        viewport: { width, height: 780 },
        isMobile: width < 400,
        hasTouch: width < 400,
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.setDefaultTimeout(12000);
      const byId = (id) => page.getByTestId(id);
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/conversation-send.html?orchestration=1&modelEmphasis&existing${width < 400 ? "&english" : "&modelReadError"}`,
          { timeout: 60000 },
        );
        const editor = byId("v4-composer-input");
        const toggle = async () => {
          await byId("chat-mode-select-trigger").click();
          await byId("orchestration-toggle").click();
        };
        await editor.waitFor();
        assert.equal(await byId("orchestration-panel").count(), 0);
        // 任务编排已从 + 菜单迁入模式菜单（计划模式下方、权限分割线上方）
        await page.locator('[data-composer-control="add"]').click();
        assert.equal(await byId("orchestration-toggle").count(), 0);
        await page.keyboard.press("Escape");

        await byId("chat-mode-select-trigger").click();
        await byId("chat-mode-select-item-plan").waitFor();
        await byId("orchestration-toggle").waitFor();
        if (width === 1280) {
          await mkdir(".artifacts/orchestration-redesign", { recursive: true });
          await page.screenshot({
            path: ".artifacts/orchestration-redesign/mode-menu-orchestration-1280.png",
          });
        }
        await byId("orchestration-toggle").click();
        await byId("orchestration-panel").waitFor();
        // 0 步空态不展示按步骤/并发切换，明确呈现 AI 自动规划态
        assert.equal(await byId("orchestration-mode-steps").count(), 0);

        // 空态支持直接从面板重载失败的模型目录并一键套用/清空预设骨架
        if (width === 1280) {
          await byId("orchestration-model-reload").click();
          await byId("orchestration-model-reload").waitFor({ state: "detached" });
          await byId("orchestration-preset-plan-dev-review").click();
          assert.equal(await byId("orchestration-row").count(), 4);
          await byId("orchestration-clear").click();
          assert.equal(await byId("orchestration-row").count(), 0);
          await editor.fill("@Fixture");
          await page.getByText("gpt-6-luna", { exact: true }).first().click();
        } else {
          await editor.fill("@gpt-6-luna");
          await page.getByText("gpt-6-luna", { exact: true }).first().waitFor();
          await editor.press("Enter");
        }
        await byId("orchestration-task").fill("Build API");
        await byId("orchestration-role").click();
        await page.getByRole("option", { name: /backend/i }).click();
        await byId("orchestration-primary-reasoning").click();
        await page.getByRole("option").first().click();
        await byId("orchestration-primary-speed").click();
        await page.getByRole("option").last().click();
        // 高级选项默认折叠，展开后配置重试与备用模型
        await byId("orchestration-advanced-toggle").click();
        await byId("orchestration-retries").click();
        await page.getByRole("option", { name: "2", exact: true }).click();
        await byId("orchestration-fallback-model").click();
        if (width === 1280)
          await page.locator('[data-model-provider-key][role="menuitem"]').hover();
        await byId("chat-model-select-item-custom:custom:gpt-6.1-sol").click();
        assert.ok(
          await page.getByRole("dialog").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        );
        await byId("orchestration-save").click();

        // 面板顶栏自带「退出 ×」，无需重新打开 + 菜单即可退出并保留未发送草稿
        await byId("orchestration-exit").click();
        assert.equal(await byId("orchestration-panel").count(), 0);
        await editor.fill("Plain text");
        const send = byId("v4-composer-send");
        const readCall = async (index) => {
          await page.waitForFunction((n) => globalThis.__sendFixture.calls.length > n, index);
          return page.evaluate((n) => globalThis.__sendFixture.calls[n], index);
        };
        await send.click();
        assert.equal((await readCall(0)).options.submission.orchestration, undefined);

        await toggle();
        await editor.fill("/goal separate");
        await page.waitForFunction(
          () => document.querySelector('[data-testid="v4-composer-send"]')?.disabled,
        );
        await page.keyboard.press("Escape");
        // 关闭「发后退出」以验证连续编排留存模式，随后再验证默认发后退出
        await byId("orchestration-auto-exit").uncheck();
        await byId("orchestration-collapse").click();
        await editor.fill("Release");
        await page.evaluate(() => {
          globalThis.__sendFixture.fail = true;
        });
        await send.click();
        await page.getByText("fixture-send-failed", { exact: true }).waitFor();
        const first = await readCall(1);
        assert.equal(first.options.submission.modelSelection.modelId, "demo");
        const chosen = first.options.submission.orchestration.stages[0][0];
        assert.equal(chosen.selection.modelId, "gpt-6-luna");
        assert.equal(chosen.fallback.modelId, "gpt-6.1-sol");
        assert.equal(chosen.role, "backend");
        assert.equal(chosen.retries, 2);
        assert.equal(chosen.selection.options.reasoningLevel, "low");
        assert.equal(chosen.selection.options.speed, "fast");
        assert.equal(first.text, "Release");
        await page.evaluate(() => {
          globalThis.__sendFixture.fail = false;
        });
        await send.click();
        assert.deepEqual(
          (await readCall(2)).options.submission.orchestration,
          first.options.submission.orchestration,
        );
        await byId("orchestration-collapse").click();
        await byId("orchestration-row").waitFor({ state: "detached" });
        await editor.fill("Please plan this");
        await send.click();
        assert.deepEqual((await readCall(3)).options.submission.orchestration, {
          mode: "auto",
          stages: [],
        });

        const plan = {
          mode: "steps",
          stages: [[{ id: "spec", kind: "main", task: "Write requirements" }], [chosen]],
        };
        await page.evaluate(
          (plan) =>
            globalThis.__importPlan("```lcode-orchestration\n" + JSON.stringify(plan) + "\n```"),
          plan,
        );
        await byId("orchestration-row").nth(1).waitFor();
        // 单输入框架构：步骤卡片内彻底没有独立文本输入框，点击并行添加后由底部唯一富文本主输入框承接编辑
        assert.equal(
          await page
            .locator(
              '[data-testid="orchestration-panel"] input[type="text"], [data-testid="orchestration-panel"] textarea',
            )
            .count(),
          0,
        );
        await byId("orchestration-parallel").last().click();
        await byId("orchestration-focus-bar").waitFor();
        await editor.fill("Build UI @DESIGN.md");
        // 编辑步骤期间上传图片：图片右上角展示关闭按钮、自动归属当前步骤，并支持多选归属到多个步骤 + 桌面悬停放大预览
        const samplePng = {
          name: "mockup.png",
          mimeType: "image/png",
          buffer: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC",
            "base64",
          ),
        };
        await page.locator('input[type="file"][multiple]').setInputFiles(samplePng);
        const imageCard = page.locator('[data-composer-attachment-kind="image"]').first();
        await imageCard.waitFor();
        const removeBtn = imageCard.locator("[data-composer-attachment-remove]");
        const cardBox = await imageCard.boundingBox();
        const removeBox = await removeBtn.boundingBox();
        assert.ok(cardBox && removeBox);
        assert.ok(removeBox.x >= cardBox.x + cardBox.width - 24);
        assert.ok(removeBox.y <= cardBox.y + 8);

        // 同时将该图片也勾选给第 2 步第一个任务（Build API），验证一张图多步公用
        const apiTaskId = await byId("orchestration-row").nth(1).getAttribute("data-task-id");
        assert.ok(apiTaskId);
        await byId(`orchestration-step-attach-${apiTaskId}`).click();
        await page
          .locator(`[data-testid^="orchestration-step-attach-item-${apiTaskId}-"]`)
          .first()
          .click();
        await page.keyboard.press("Escape");

        if (width === 1280) {
          await mkdir(".artifacts/orchestration-redesign", { recursive: true });
          await page.screenshot({
            path: ".artifacts/orchestration-redesign/composer-swimlanes-1280.png",
          });
          // 桌面端鼠标移入图片缩略图应浮层放大预览并展示该图片当前用于哪些步骤
          await imageCard.hover();
          await byId("composer-attachment-hover-preview").waitFor();
          await page.screenshot({
            path: ".artifacts/orchestration-redesign/image-hover-zoom-1280.png",
          });
          await page.mouse.move(10, 10);
        }

        // 点击「完成并返回总需求」切换回总需求编辑态
        await byId("orchestration-focus-done").click();
        await byId("orchestration-focus-bar").waitFor({ state: "detached" });

        await byId("orchestration-workflow").click();
        await byId("orchestration-workflow-name").click();
        await page.getByRole("option", { name: "review-diff" }).click();
        await byId("orchestration-task").fill("Review");
        await byId("orchestration-save").click();
        assert.equal(await byId("orchestration-row").count(), 4);

        // 重新勾选「发后退出」，发送后应消费计划并自动关闭编排面板
        await byId("orchestration-auto-exit").check();
        await send.click();
        const mixed = await readCall(4);
        const { stages } = mixed.options.submission.orchestration;
        assert.deepEqual(
          stages.map((group) => group.map((task) => task.kind)),
          [["main"], ["agent", "agent"], ["workflow"]],
        );
        assert.equal(stages[2][0].workflow.name, "review-diff");
        assert.match(stages[1][0].task, /Build API[\s\S]*mockup\.png/);
        assert.match(stages[1][1].task, /Build UI @DESIGN\.md[\s\S]*mockup\.png/);
        assert.match(mixed.text, /^1\. Write requirements\n2\. Build API/);
        await byId("orchestration-panel").waitFor({ state: "detached" });
        assert.deepEqual(errors, []);
      } catch (error) {
        assert.deepEqual(errors, []);
        throw error;
      } finally {
        await page.close();
      }
    });
  }
});
