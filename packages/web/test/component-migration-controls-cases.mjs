import assert from "node:assert/strict";

// C12–C16 共享控件原语契约回归：DatePicker、RadioGroup、NumberInput、DataTable、TooltipButton、AutomationSwitchToggle。
export async function runNewControlsCases({ t, page, load }) {
  await t.test(
    "C12-C16 shared controls: DatePicker, RadioGroup, NumberInput, DataTable, TooltipButton and Switch",
    async () => {
      await load("component-migration-controls.html");

      // C12 DatePicker：无原生 input[type="date"]，getByLabel 唯一命中输入框且透传 min/max，点击打开 Radix 日历弹层。
      assert.equal(await page.locator('input[type="date"]').count(), 0);
      const datePicker = page.getByTestId("demo-date-picker");
      await datePicker.waitFor();
      const dateInput = page.getByLabel("筛选开始日期", { exact: true });
      const openCalendar = datePicker.getByRole("button", { name: "筛选开始日期 · 选择日期" });
      assert.equal(await dateInput.inputValue(), "2026-06-15");
      assert.equal(await dateInput.getAttribute("min"), "2026-06-10");
      assert.equal(await dateInput.getAttribute("max"), "2026-06-20");
      await openCalendar.click();
      const calendarDialog = page.locator('[data-slot="popover-content"]');
      await calendarDialog.waitFor();
      // 2026-06-09 低于 min(2026-06-10) 必须禁用；2026-06-18 可选。
      assert.equal(
        await calendarDialog.getByRole("button", { name: "2026-06-09" }).isDisabled(),
        true,
      );
      await calendarDialog.getByRole("button", { name: "2026-06-18" }).click();
      assert.equal(await page.getByTestId("demo-date-value").innerText(), "2026-06-18");
      await calendarDialog.waitFor({ state: "hidden" });

      // 清空日期：重新打开弹层并点击清空按钮
      await openCalendar.click();
      await calendarDialog.waitFor();
      await calendarDialog.getByRole("button", { name: "清空" }).click();
      assert.equal(await page.getByTestId("demo-date-value").innerText(), "");
      await calendarDialog.waitFor({ state: "hidden" });

      // C13 RadioGroup：roving tabindex + 方向键游标切换
      const fastRadio = page.getByRole("radio", { name: "fast" });
      const balancedRadio = page.getByRole("radio", { name: "balanced" });
      assert.equal(await fastRadio.getAttribute("aria-checked"), "true");
      await fastRadio.click();
      // Radix RovingFocusGroup 在 setTimeout(0) 里移交焦点；0ms 合成按键会在移交前先触发 keyup。
      await page.keyboard.press("ArrowRight", { delay: 30 });
      await page.getByTestId("demo-radio-value").filter({ hasText: "balanced" }).waitFor();
      assert.equal(await balancedRadio.getAttribute("aria-checked"), "true");

      // C14 NumberInput：带 unit 与主题化 stepper 步进按钮，尊重 min/max 边界
      const numInput = page.getByTestId("demo-number-input");
      assert.equal(await numInput.inputValue(), "14");
      const stepUp = page.getByRole("button", { name: "增大字号" });
      const stepDown = page.getByRole("button", { name: "减小字号" });
      await stepUp.click();
      await stepUp.click();
      assert.equal(await page.getByTestId("demo-number-value").innerText(), "16");
      assert.equal(await stepUp.isDisabled(), true);
      await stepDown.click();
      assert.equal(await page.getByTestId("demo-number-value").innerText(), "15");
      assert.equal(await stepUp.isDisabled(), false);

      // C16 AutomationSwitchToggle（Radix Switch）
      const toggle = page.getByRole("switch", { name: "启用自动化" });
      assert.equal(await toggle.getAttribute("aria-checked"), "false");
      await toggle.click();
      assert.equal(await toggle.getAttribute("aria-checked"), "true");
      assert.equal(await page.getByTestId("demo-switch-value").innerText(), "true");

      // C16 TooltipButton：不渲染原生 title，在聚焦/悬浮时显示主题化 Tooltip（含禁用态）
      const tipButton = page.getByTestId("demo-tooltip-button");
      assert.equal(await tipButton.getAttribute("title"), null);
      await tipButton.hover();
      await page
        .locator('[data-slot="tooltip-content"]')
        .filter({ hasText: "刷新当前视图" })
        .waitFor();
      const disabledTipButton = page.getByTestId("demo-disabled-tooltip-button");
      assert.equal(await disabledTipButton.getAttribute("title"), null);
      assert.equal(await disabledTipButton.isDisabled(), true);

      // C16 DataTable：渲染统一 data-slot 表格结构
      assert.equal(await page.locator('[data-slot="data-table"]').count(), 1);
      assert.equal(await page.locator('[data-slot="data-table-head"]').count(), 2);
      assert.equal(
        await page.locator('[data-slot="data-table-cell"]').first().innerText(),
        "GLM-5",
      );
    },
  );
}
