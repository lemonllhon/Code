import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

const PANEL_SELECTOR = '[data-testid="prompt-suggestion-panel"]';
const HOST_SELECTOR = '[data-prompt-trigger-panel-host="true"]';

async function openInlineEditForRow(page, rowId, errors = []) {
  const row = page.getByTestId(`v4-row-${rowId}`);
  await row.waitFor().catch(async (error) => {
    throw new Error(
      `${error.message}\npageErrors=${JSON.stringify(errors)}\nbody=${await page.locator("body").innerText()}`,
    );
  });
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  const editButton = page.getByTestId(`v4-edit-${rowId}`);
  await editButton.click();
  const input = page.getByTestId(`v4-edit-input-${rowId}`);
  await input.waitFor();
  return { row, input, form: input.locator("xpath=ancestor::form[1]") };
}

async function readOverlayGeometry(page, formLocator, panelLocator) {
  const [headerRect, scrollRect, formRect, panelRect, viewport, hostInfo] = await Promise.all([
    page
      .getByTestId("fixture-workspace-header")
      .evaluate((el) => el.getBoundingClientRect().toJSON()),
    page
      .locator('[data-v4-timeline-scroll="true"]')
      .evaluate((el) => el.getBoundingClientRect().toJSON()),
    formLocator.evaluate((el) => el.getBoundingClientRect().toJSON()),
    panelLocator.evaluate((el) => {
      const rect = el.getBoundingClientRect().toJSON();
      const style = getComputedStyle(el);
      const listbox = el.querySelector('[role="listbox"]');
      const listboxRect = listbox ? listbox.getBoundingClientRect().toJSON() : null;
      return {
        ...rect,
        visibility: style.visibility,
        opacity: Number(style.opacity),
        listboxScrollHeight: listbox?.scrollHeight ?? 0,
        listboxClientHeight: listbox?.clientHeight ?? 0,
        listboxTop: listboxRect?.top ?? null,
        listboxBottom: listboxRect?.bottom ?? null,
        insideTimelineScroll: Boolean(el.closest('[data-v4-timeline-scroll="true"]')),
      };
    }),
    page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })),
    panelLocator.evaluate((el) => {
      const host = el.closest('[data-prompt-trigger-panel-host="true"]');
      const popover = el.closest('[data-slot="popover-content"]');
      return {
        side: host?.getAttribute("data-side") ?? popover?.getAttribute("data-side") ?? null,
        hostZIndex: host
          ? getComputedStyle(host).zIndex
          : popover
            ? getComputedStyle(popover).zIndex
            : null,
      };
    }),
  ]);
  return { headerRect, scrollRect, formRect, panelRect, viewport, hostInfo };
}

test(
  "行内编辑顶部消息时触发面板与 + 菜单自动翻转下方不被裁切，底栏与中下部编辑保持上方展开",
  { timeout: 180_000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);

    await t.test("新建会话首条消息行内编辑：/、@ 与 + 菜单自动向下展开且完整可见", async () => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.stack || error.message));
      page.setDefaultTimeout(15_000);

      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/prompt-trigger-panel-placement.html?turns=1`,
          { timeout: 60_000 },
        );
        // rowId 1=modelChange, 2=turnHeader, 3=first userInput
        const { input, form } = await openInlineEditForRow(page, 3, errors);

        // 1. 清空并输入 /re 复现原截图场景
        await input.click();
        await page.keyboard.press("Control+A");
        await page.keyboard.press("Backspace");
        await page.keyboard.type("/re");

        const slashPanel = page.locator(`${HOST_SELECTOR} ${PANEL_SELECTOR}[data-trigger="/"]`);
        await slashPanel.waitFor();
        await page.locator('[data-option-id="slash:review"]').waitFor();

        const slashGeo = await readOverlayGeometry(page, form, slashPanel);
        assert.equal(
          slashGeo.panelRect.insideTimelineScroll,
          false,
          "触发面板必须脱离时间线滚动容器",
        );
        assert.equal(
          slashGeo.hostInfo.side,
          "bottom",
          "首条顶部消息编辑时 / 面板必须翻转到编辑框下方",
        );
        assert.ok(
          slashGeo.panelRect.top >= slashGeo.formRect.bottom + 2,
          `面板应位于编辑框下方而非覆盖输入区: panelTop=${slashGeo.panelRect.top}, formBottom=${slashGeo.formRect.bottom}`,
        );
        assert.ok(slashGeo.panelRect.top >= slashGeo.headerRect.bottom, "面板不得侵入顶部工作区栏");
        assert.ok(
          slashGeo.panelRect.bottom <= slashGeo.viewport.height - 6,
          `面板底边必须在视口内: panelBottom=${slashGeo.panelRect.bottom}, vh=${slashGeo.viewport.height}`,
        );
        assert.ok(
          Math.abs(slashGeo.panelRect.left - slashGeo.formRect.left) <= 1 &&
            Math.abs(slashGeo.panelRect.width - slashGeo.formRect.width) <= 1,
          "面板水平位置与宽度应对齐编辑框",
        );

        // 顶部最佳匹配项应完全可见并可点击插入（不再被顶边切掉）
        const reviewOption = page.locator('[data-option-id="slash:review"]');
        const reviewBox = await reviewOption.boundingBox();
        assert.ok(reviewBox && reviewBox.y >= slashGeo.panelRect.top, "首个候选行不得被裁切");
        if (process.env.LCODE_TEST_ARTIFACT_DIR) {
          await mkdir(process.env.LCODE_TEST_ARTIFACT_DIR, { recursive: true });
          await page.screenshot({
            path: join(process.env.LCODE_TEST_ARTIFACT_DIR, "inline-edit-slash-flipped-below.png"),
          });
        }
        await reviewOption.click();
        await slashPanel.waitFor({ state: "detached" });
        assert.match(await input.innerText(), /review/i);

        // 2. 输入 @ 触发 MentionPlugin，同样翻转向下并对齐
        await page.keyboard.type("@Chat");
        const mentionPanel = page.locator(`${HOST_SELECTOR} ${PANEL_SELECTOR}[data-trigger="@"]`);
        await mentionPanel.waitFor().catch(async (error) => {
          const state = await page.evaluate(() => ({
            activeTag: document.activeElement?.tagName ?? null,
            bodyText: document.body.innerText.slice(0, 300),
            hostHtml:
              document.querySelector('[data-prompt-trigger-panel-host="true"]')?.innerHTML ?? "",
          }));
          throw new Error(
            `${error.message}\nstate=${JSON.stringify(state)}\nerrors=${JSON.stringify(errors)}`,
          );
        });
        const mentionGeo = await readOverlayGeometry(page, form, mentionPanel);
        assert.equal(mentionGeo.hostInfo.side, "bottom", "@ 面板在顶部编辑时同样应翻转到下方");
        assert.ok(mentionGeo.panelRect.top >= mentionGeo.formRect.bottom + 2);
        assert.ok(mentionGeo.panelRect.bottom <= mentionGeo.viewport.height - 6);
        await page.keyboard.press("Escape");
        await mentionPanel.waitFor({ state: "detached" });
        // Escape 仅关闭触发面板，不退出行内编辑
        assert.equal(await input.isVisible(), true);

        // 3. 点击行内编辑框中的 + 菜单：翻转向下时必须贴编辑框底边，不得遮挡输入区
        await form.locator('[data-composer-control="add"]').click();
        const actionPanel = page.locator(
          `[data-slot="popover-content"] ${PANEL_SELECTOR}[data-trigger="+"]`,
        );
        await actionPanel.waitFor();
        const actionGeo = await readOverlayGeometry(page, form, actionPanel);
        assert.equal(actionGeo.hostInfo.side, "bottom", "+ 菜单在顶部编辑时应翻转到下方");
        assert.ok(
          actionGeo.panelRect.top >= actionGeo.formRect.bottom + 2,
          `+ 菜单翻转后不得覆盖输入框: panelTop=${actionGeo.panelRect.top}, formBottom=${actionGeo.formRect.bottom}`,
        );
        assert.ok(actionGeo.panelRect.bottom <= actionGeo.viewport.height - 6);
        if (process.env.LCODE_TEST_ARTIFACT_DIR) {
          await mkdir(process.env.LCODE_TEST_ARTIFACT_DIR, { recursive: true });
          await page.screenshot({
            path: join(process.env.LCODE_TEST_ARTIFACT_DIR, "inline-edit-plus-flipped-below.png"),
          });
        }
        await page.keyboard.press("Escape");
        await actionPanel.waitFor({ state: "detached" });

        // 4. 取消行内编辑后，验证底部主输入框的 / 与 + 菜单保持向上展开
        await page.getByTestId("v4-edit-cancel-3").click();
        await input.waitFor({ state: "detached" });

        const mainInput = page.getByTestId("fixture-main-input");
        const mainForm = mainInput.locator("xpath=ancestor::form[1]");
        await mainInput.click();
        await page.keyboard.type("/re");
        await slashPanel.waitFor();
        const mainSlashGeo = await readOverlayGeometry(page, mainForm, slashPanel);
        assert.equal(mainSlashGeo.hostInfo.side, "top", "底部主输入框的 / 面板必须保持向上展开");
        assert.ok(
          mainSlashGeo.panelRect.bottom <= mainSlashGeo.formRect.top - 2,
          "底部主输入框面板应贴合输入卡片上方",
        );
        assert.ok(mainSlashGeo.panelRect.top >= mainSlashGeo.headerRect.bottom + 4);
        await page.keyboard.press("Escape");
        await slashPanel.waitFor({ state: "detached" });

        await mainForm.locator('[data-composer-control="add"]').click();
        await actionPanel.waitFor();
        const mainActionGeo = await readOverlayGeometry(page, mainForm, actionPanel);
        assert.equal(mainActionGeo.hostInfo.side, "top", "底部主输入框的 + 菜单应向上展开");
        assert.ok(mainActionGeo.panelRect.bottom <= mainActionGeo.formRect.top - 2);
        await page.keyboard.press("Escape");
        await actionPanel.waitFor({ state: "detached" });

        assert.deepEqual(
          errors,
          [],
          `unexpected page errors: ${errors.join("\n")}\n${diagnostics()}`,
        );
      } finally {
        await page.close();
      }
    });

    await t.test(
      "多轮长会话：靠底编辑向上展开脱离遮罩，滚出可视区自动隐藏；矮屏与手机窄屏不溢出",
      async () => {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
        const errors = [];
        page.on("pageerror", (error) => errors.push(error.stack || error.message));
        page.setDefaultTimeout(15_000);

        try {
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/prompt-trigger-panel-placement.html?turns=10`,
            { timeout: 60_000 },
          );
          // 10 轮会话：第 10 轮 userInput rowId = 1 + 9*3 + 2 = 30
          const { input, form } = await openInlineEditForRow(page, 30, errors);
          await input.click();
          await page.keyboard.press("Control+A");
          await page.keyboard.press("Backspace");
          await page.keyboard.type("/re");

          const slashPanel = page.locator(`${HOST_SELECTOR} ${PANEL_SELECTOR}[data-trigger="/"]`);
          await slashPanel.waitFor();
          const bottomTurnGeo = await readOverlayGeometry(page, form, slashPanel);
          assert.equal(
            bottomTurnGeo.hostInfo.side,
            "top",
            "靠下消息编辑时上方空间充裕，应向上展开",
          );
          assert.ok(bottomTurnGeo.panelRect.bottom <= bottomTurnGeo.formRect.top - 2);
          assert.ok(bottomTurnGeo.panelRect.top >= bottomTurnGeo.headerRect.bottom + 4);
          assert.equal(bottomTurnGeo.panelRect.insideTimelineScroll, false);

          // 向上滚到会话最顶，使第 10 轮编辑框完全滚出时间线可视区 -> 浮层应自动隐藏而非悬空
          await page.locator('[data-v4-timeline-scroll="true"]').evaluate((el) => {
            el.scrollTop = 0;
          });
          await page.waitForFunction(() => {
            const host = document.querySelector('[data-prompt-trigger-panel-host="true"]');
            return host && getComputedStyle(host).visibility === "hidden";
          });

          // 矮屏视口（1280x420）下验证底部主输入框面板不侵入顶栏并收敛高度
          await page.setViewportSize({ width: 1280, height: 420 });
          const mainInput = page.getByTestId("fixture-main-input");
          const mainForm = mainInput.locator("xpath=ancestor::form[1]");
          await mainInput.click();
          await page.keyboard.type("/");
          await slashPanel.waitFor();
          const shortGeo = await readOverlayGeometry(page, mainForm, slashPanel);
          assert.equal(shortGeo.hostInfo.side, "top");
          assert.ok(
            shortGeo.panelRect.top >= shortGeo.headerRect.bottom + 4,
            `矮屏下面板不得压住顶部栏: panelTop=${shortGeo.panelRect.top}, headerBottom=${shortGeo.headerRect.bottom}`,
          );
          assert.ok(
            shortGeo.panelRect.listboxScrollHeight >= shortGeo.panelRect.listboxClientHeight,
            "矮屏下列表应保持内部可滚动",
          );
          await page.keyboard.press("Escape");

          // 手机窄屏（390x800）编辑首条顶部消息：不产生横向溢出且自动翻转下方
          await page.setViewportSize({ width: 390, height: 800 });
          await page.goto(
            `http://127.0.0.1:${port}/test/fixtures/prompt-trigger-panel-placement.html?turns=1`,
            { timeout: 60_000 },
          );
          const mobileEdit = await openInlineEditForRow(page, 3, errors);
          await mobileEdit.input.click();
          await page.keyboard.press("Control+A");
          await page.keyboard.press("Backspace");
          await page.keyboard.type("/re");
          await slashPanel.waitFor();
          const mobileGeo = await readOverlayGeometry(page, mobileEdit.form, slashPanel);
          assert.equal(mobileGeo.hostInfo.side, "bottom", "手机窄屏编辑首条消息时应翻转到下方");
          assert.ok(mobileGeo.panelRect.left >= 8);
          assert.ok(mobileGeo.panelRect.right <= 390 - 8 + 1);
          assert.ok(mobileGeo.panelRect.top >= mobileGeo.formRect.bottom + 2);
          assert.ok(mobileGeo.panelRect.bottom <= 800 - 6);
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
            false,
            "手机窄屏不应出现整页横向滚动",
          );

          assert.deepEqual(
            errors,
            [],
            `unexpected page errors: ${errors.join("\n")}\n${diagnostics()}`,
          );
        } finally {
          await page.close();
        }
      },
    );
  },
);

test(
  "builtin slash descriptions follow the live locale and preserve a custom command's copy",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    t.after(() => page.close());
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/prompt-trigger-panel-placement.html`);
    await page.getByTestId("fixture-main-input").click();
    await page.keyboard.type("/");
    const learn = page.locator('[data-option-id="slash:learn"]');
    await learn.getByText("提炼会话经验，审阅项目配置和规则，可联合整理记忆。").waitFor();
    const joint = page.locator('[data-option-id="slash:learn --memory"]');
    assert.equal(await joint.count(), 1, "输入 / 应单独展示联合学习命令");
    await joint.getByText("联合审阅项目规则和记忆，逐项确认保存。").waitFor();
    await page
      .locator('[data-option-id="slash:compact"]')
      .getByText("压缩当前对话，可指定摘要要保留的内容。")
      .waitFor();
    await page
      .locator('[data-option-id="slash:help"]')
      .getByText("Custom help description")
      .waitFor();
    for (const [name, description] of [
      ["goal", "查看或设置当前会话目标。"],
      ["init", "创建或更新工作区的 AGENTS.md。"],
      ["memory", "整理合并项目记忆文件并更新 MEMORY.md 索引。"],
      ["plan", "切换到计划模式，可同时提交任务。"],
    ]) {
      await page.locator(`[data-option-id="slash:${name}"]`).getByText(description).waitFor();
    }
    await page.getByRole("button", { name: "Switch language" }).click();
    await page
      .locator('[data-option-id="slash:memory"]')
      .getByText("Organize and merge Project Memory files and update the MEMORY.md index.")
      .waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
      false,
      "窄屏切换到英文后，命令摘要不应使页面横向溢出",
    );
    await learn
      .getByText(
        "Extract conversation lessons, review project settings and rules, then choose what to save.",
      )
      .waitFor();
    await joint
      .getByText("Review project rules and memory together, then confirm each change.")
      .waitFor();
    await page.setViewportSize({ width: 320, height: 800 });
    const jointLabel = joint.getByText("/learn --memory", { exact: true });
    assert.ok(
      await jointLabel.evaluate((el) => el.scrollWidth <= el.clientWidth),
      "窄屏下联合命令必须显示完整参数",
    );
    await joint.click();
    await joint.waitFor({ state: "detached" });
    assert.equal(
      (await page.getByTestId("fixture-composer-draft").textContent()).trim(),
      "/learn --memory",
    );
    assert.equal(await page.getByTestId("fixture-submitted").textContent(), "");
  },
);

test(
  "slash menu keeps /learn primary and submits /learn --memory with an optional topic",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    t.after(() => page.close());
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/prompt-trigger-panel-placement.html`);
    const editor = page.getByTestId("fixture-main-input");
    await editor.click();
    await page.keyboard.type("/");
    const learn = page.locator('[data-option-id="slash:learn"]');
    await learn.waitFor();
    const options = await page
      .locator('[data-option-id^="slash:"]')
      .evaluateAll((rows) =>
        rows
          .map((row) => row.dataset.optionId)
          .filter((id) => id.startsWith("slash:learn") || id === "slash:memory"),
      );
    assert.deepEqual(options, ["slash:learn", "slash:learn --memory", "slash:memory"]);
    await page.keyboard.type("learn");
    await page.locator('[data-option-id="slash:learn"][aria-selected="true"]').waitFor();
    await page.keyboard.press("ArrowDown");
    await page.locator('[data-option-id="slash:learn --memory"][aria-selected="true"]').waitFor();
    await page.keyboard.press("Tab");
    await learn.waitFor({ state: "detached" });
    const submitted = page.getByTestId("fixture-submitted");
    assert.equal(await submitted.textContent(), "");
    await page.keyboard.insertText("发布流程");
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () => document.querySelector('[data-testid="fixture-submitted"]')?.textContent,
    );
    assert.equal(await submitted.textContent(), "/learn --memory 发布流程");
  },
);
