import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

async function pickSelectOption(page, trigger, optionMatcher) {
  await trigger.click();
  const option = page.getByRole("option", { name: optionMatcher }).first();
  await option.waitFor({ state: "visible" });
  await option.click();
}

async function pickModelOption(page, trigger, modelName, width) {
  await trigger.click();
  if (width >= 640) {
    const providerMenu = page.locator('[data-model-provider-key][role="menuitem"]').first();
    if ((await providerMenu.count()) > 0 && (await providerMenu.isVisible())) {
      await providerMenu.hover();
    }
  }
  const item = page.getByRole("menuitemradio", { name: modelName }).first();
  if ((await item.count()) > 0) {
    await item.waitFor({ state: "visible" });
    await item.click();
    return;
  }
  await page.getByText(modelName, { exact: true }).last().click();
}

for (const width of [390, 1280]) {
  test(
    `model plans can be created, bound to projects, unbound inline, and edited in dialogs (${width}px)`,
    { timeout: 120000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/git-commit-dialog.html?plans&english`,
        );
        const button = (name) => page.getByRole("button", { name, exact: true });
        const manage = button("Manage plans");
        const back = button("Back to project config");
        const project = page.getByTestId("project-plan-select");
        const remove = button("Delete");

        await button("Go to project config").click();
        await page.getByLabel("Scope").selectOption("p");
        await manage.click();
        await button("New plan").first().click();

        await page.getByRole("dialog").getByLabel("Plan name").fill("Mobile");
        assert.match(
          await page.getByTestId("plan-tier-defaultModel-model").innerText(),
          /Inherit main session/u,
        );
        await pickSelectOption(
          page,
          page.getByTestId("plan-role-tester-strategy"),
          "Inherit main session",
        );
        await pickSelectOption(page, page.getByTestId("plan-role-tester-reasoning"), "High");
        await pickModelOption(
          page,
          page.getByTestId("plan-tier-defaultModel-model"),
          "large",
          width,
        );
        await button("Save").first().click();

        assert.equal(await page.getByTestId("global-default-plan-select").count(), 0);
        await back.click();
        assert.match(await project.innerText(), /No plan/u);
        await project.click();
        const picker = page.getByRole("dialog", { name: "Project model plan" });
        await picker.getByRole("radio", { name: "Mobile" }).click();
        await picker.getByRole("button", { name: "Cancel" }).click();
        assert.match(await project.innerText(), /No plan/u);
        await project.click();
        await picker.getByRole("radio", { name: "Mobile" }).click();
        await picker.getByRole("button", { name: "Apply" }).click();
        await picker.waitFor({ state: "detached" });
        assert.match(await project.innerText(), /Mobile/u);
        const preview = page.getByTestId("plan-preview-toggle");
        const dialog = page.getByRole("dialog", { name: "Role model preview" });
        const selectBox = await project.boundingBox();
        const previewBox = await preview.boundingBox();
        assert.equal(previewBox.height, selectBox.height);
        if (width === 1280) assert.equal(previewBox.y, selectBox.y);
        else assert.equal(previewBox.width, selectBox.width);
        await preview.click();
        await dialog.getByTestId("effective-plan-architect").getByText(/large/u).waitFor();
        await dialog
          .getByTestId("effective-plan-tester")
          .getByText(/Inherit main session/u)
          .waitFor();

        assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth));
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
        assert.ok(await preview.evaluate((node) => node === document.activeElement));
        await manage.click();
        assert.equal(await page.getByTestId("context-plan-select").count(), 0);
        await page.getByTestId("model-plans-list").waitFor();
        assert.ok(await remove.isDisabled());

        await button("Edit").click();
        await page.getByTestId("plan-copy-bind").waitFor();
        await page.getByTestId("plan-fallback-fixed").waitFor();
        assert.match(await page.getByTestId("plan-tier-defaultModel-model").innerText(), /large/u);
        await page.getByLabel("Plan name").fill("Updated");
        await pickSelectOption(
          page,
          page.getByTestId("plan-role-tester-strategy"),
          "Follow plan default",
        );
        await button("Save").first().click();

        await back.click();
        assert.match(await project.innerText(), /Updated/u);
        await preview.click();
        const tester = dialog.getByTestId("effective-plan-tester");
        await tester.getByText(/Default model.*large/u).waitFor();
        assert.match(await tester.innerText(), /Updated/u);
        await dialog.getByRole("button", { name: "Close" }).click();
        await dialog.waitFor({ state: "detached" });

        // 直接在模型方案卡片中一键解除项目引用，验证关闭项目后仍可正常解绑并删除方案
        await manage.click();
        assert.ok(await remove.isDisabled());
        await page.getByTestId("unbind-project-new-p").click();
        assert.equal(await remove.isDisabled(), false);

        await button("Edit").click();
        await page.getByTestId("plan-copy-bind").click();
        await page.getByLabel("Plan name").fill("Private");
        await button("Save and apply").click();
        await page.getByTestId("model-plans-list").getByText("Private").first().waitFor();
        await page.getByTestId("unbind-project-copy-p").click();
        await remove.first().click();
        await button("Confirm deletion").click();
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          true,
        );
        await back.click();
        assert.match(await project.innerText(), /No plan/u);
      } finally {
        await page.close();
      }
    },
  );
}

test(
  "plan editor supports batch role rules, individual models and independent copies",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
    try {
      await page.goto(
        `http://127.0.0.1:${port}/test/fixtures/git-commit-dialog.html?plans&english`,
      );
      const button = (name) => page.getByRole("button", { name, exact: true });
      const strategy = (id) => page.getByTestId(`plan-role-${id}-strategy`);

      await button("New plan").first().click();
      await page.getByLabel("Plan name").fill("Original");

      await pickModelOption(page, page.getByTestId("plan-tier-defaultModel-model"), "large", 390);
      await page
        .getByTestId("plan-tier-defaultModel")
        .getByText("Model", { exact: true })
        .waitFor();
      await page
        .getByTestId("plan-tier-defaultModel")
        .getByText("Reasoning", { exact: true })
        .waitFor();
      await pickModelOption(page, page.getByTestId("plan-tier-fallback-model"), "large", 390);
      assert.match(await page.getByTestId("plan-tier-fallback-model").innerText(), /large/u);
      await page.getByTestId("plan-tier-fallback-clear").click();
      assert.match(await page.getByTestId("plan-tier-fallback-model").innerText(), /Off/u);

      await pickSelectOption(page, page.getByTestId("plan-roles-team-filter"), "Pair");
      await page.getByRole("checkbox", { name: "Select all visible" }).click();
      // 验证批量勾选条的取消勾选（×）按钮
      await page.getByTestId("plan-role-batch-clear-selection").click();
      assert.equal(await page.getByTestId("plan-roles-batch-bar").count(), 0);

      await page.getByRole("checkbox", { name: "Select all visible" }).click();
      await pickSelectOption(
        page,
        page.getByTestId("plan-role-batch-strategy"),
        "Inherit main session",
      );
      await button("Apply").click();
      await pickSelectOption(page, page.getByTestId("plan-roles-team-filter"), "All roles");
      assert.match(await strategy("architect").innerText(), /Inherit main session/u);
      assert.match(await strategy("tester").innerText(), /Inherit main session/u);
      assert.match(await strategy("backend").innerText(), /Follow plan default/u);

      await pickSelectOption(page, strategy("tester"), "Specific model");
      assert.ok(await button("Save").first().isDisabled());
      // 选用「指定模型」时联动展开详情区并显式标注 Model / Reasoning / Speed
      const testerDetails = page.getByTestId("plan-role-tester-details");
      await testerDetails.waitFor({ state: "visible" });
      await testerDetails
        .getByTestId("plan-role-tester-fixed")
        .getByText("Model", { exact: true })
        .waitFor();
      await pickModelOption(page, page.getByTestId("plan-role-tester-fixed-model"), "large", 390);
      await testerDetails
        .getByTestId("plan-role-tester-fixed")
        .getByText("Reasoning", { exact: true })
        .waitFor();
      await testerDetails
        .getByTestId("plan-role-tester-fixed")
        .getByText("Speed", { exact: true })
        .waitFor();
      await testerDetails.getByTestId("plan-role-tester-backup-model").waitFor();
      await pickModelOption(page, page.getByTestId("plan-role-tester-backup-model"), "small", 390);
      await pickSelectOption(page, page.getByTestId("plan-role-tester-fixed-reasoning"), "Low");
      await pickSelectOption(page, page.getByTestId("plan-role-tester-fixed-speed"), "Fast");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await button("Save").first().click();

      await button("Copy plan").click();
      assert.match(await page.getByTestId("plan-role-tester-fixed-model").innerText(), /large/u);
      assert.match(await page.getByTestId("plan-role-tester-fixed-reasoning").innerText(), /Low/u);
      assert.match(await page.getByTestId("plan-role-tester-backup-model").innerText(), /small/u);
      assert.match(await page.getByTestId("plan-role-tester-fixed-speed").innerText(), /Fast/u);

      await page.getByLabel("Plan name").fill("Independent");
      await pickSelectOption(page, strategy("tester"), "Inherit main session");
      await page
        .getByTestId("plan-role-tester-details")
        .getByText("Reasoning", { exact: true })
        .waitFor();
      await pickSelectOption(page, page.getByTestId("plan-role-tester-reasoning"), "High");
      await button("Save").first().click();

      await button("Edit").first().click();
      assert.match(await strategy("tester").innerText(), /Specific model/u);
      await button("Cancel").first().click();

      await button("Edit").last().click();
      assert.match(await strategy("tester").innerText(), /Inherit main session/u);
      assert.match(await page.getByTestId("plan-role-tester-reasoning").innerText(), /High/u);
      // 验证单行 × 一键清空恢复「跟随方案默认」并收起联动参数区
      await page.getByTestId("plan-role-tester-clear").click();
      assert.match(await strategy("tester").innerText(), /Follow plan default/u);
      assert.equal(await page.getByTestId("plan-role-tester-details").count(), 0);
      // 验证工具栏「清空全部」一键重置剩余角色规则
      await page.getByTestId("plan-roles-clear-all").click();
      assert.match(await strategy("architect").innerText(), /Follow plan default/u);
      await button("Cancel").first().click();

      await button("Edit").last().click();
      assert.match(await strategy("tester").innerText(), /Inherit main session/u);
    } finally {
      await page.close();
    }
  },
);

test(
  "subagents top-level tabs expose project config, role teams, and round-trip navigation",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/subagent-speed.html?withProjects&english`,
        );
        // 活跃项目只决定项目选择器的预选值。
        await page.getByTestId("subagents-role-team-toolbar").waitFor({ state: "visible" });
        const projectSelect = page.getByTestId("subagents-project-select");
        assert.equal(await projectSelect.count(), 0);
        const tabLayout = () =>
          page.locator('[data-testid^="subagents-top-tab-"]').evaluateAll((nodes) =>
            nodes.map((node) => {
              const { left, top, width } = node.getBoundingClientRect();
              return { text: node.textContent, left, top: top + scrollY, width };
            }),
          );
        await page.getByTestId("subagents-tab-custom").click();
        await page.getByRole("button", { name: "New role", exact: true }).first().click();
        const isolation = page.getByTestId("role-isolated");
        assert.ok(await isolation.isChecked());
        await isolation.click();
        assert.equal(await isolation.isChecked(), false);
        await isolation.click();
        await page.keyboard.press("Escape");
        await isolation.waitFor({ state: "detached" });
        const initialLayout = await tabLayout();
        for (const tab of initialLayout.slice(0, 3)) assert.match(tab.text, /\d+$/u);
        const search = page.getByRole("searchbox").first();
        await search.fill("no-such-agent");
        assert.deepEqual(await tabLayout(), initialLayout);
        await search.clear();
        await page.getByTestId("subagents-top-tab-teams").click();
        await page.getByTestId("role-teams").waitFor();
        assert.deepEqual(await tabLayout(), initialLayout);
        await page.getByTestId("subagents-top-tab-plans").click();
        await page.getByTestId("model-plans-list").waitFor();
        assert.deepEqual(await tabLayout(), initialLayout);
        await page.getByTestId("subagents-top-tab-projects").click();
        await projectSelect.waitFor({ state: "visible" });
        assert.deepEqual(await tabLayout(), initialLayout);
        await page.getByTestId("project-model-plan-card").waitFor({ state: "visible" });
        assert.match(await projectSelect.innerText(), /alpha-app/u);
        assert.deepEqual(
          await page
            .locator('[data-testid^="subagents-top-tab-"]')
            .evaluateAll((nodes) => nodes.map((node) => node.dataset.testid)),
          [
            "subagents-top-tab-roles",
            "subagents-top-tab-teams",
            "subagents-top-tab-projects",
            "subagents-top-tab-plans",
          ],
        );

        await page.getByTestId("project-groups-individual").click();
        const standalone = page.getByTestId("extra-role-fixture-agent");
        assert.equal(await page.getByTestId("extra-role-private-agent").count(), 0);
        await standalone.click();
        await page
          .locator('[data-testid="extra-role-fixture-agent"][data-state="checked"]')
          .waitFor();
        await page
          .getByTestId("effective-roles")
          .getByText("fixture-agent", { exact: true })
          .waitFor();
        await page.getByTestId("project-groups-teams").click();
        await page
          .getByTestId("effective-roles")
          .getByText("fixture-agent", { exact: true })
          .waitFor();
        // 验证默认工作区已翻译且置顶，其余项目按首字母升序排列
        await projectSelect.click();
        const optionTexts = await page.getByRole("option").allInnerTexts();
        assert.deepEqual(
          optionTexts.map((text) => text.split("·")[0].trim()),
          ["Default workspace", "alpha-app", "closed-beta", "zebra-app"],
        );

        // 记录切换前的 DOM 实例并监听卸载，验证切换其他项目全程无卸载、无加载态闪烁
        await page.evaluate(() => {
          const ids = [
            "subagents-project-picker",
            "project-model-plan-card",
            "role-teams",
            "project-groups-exclusive",
          ];
          const nodes = Object.fromEntries(
            ids.map((id) => [id, document.querySelector(`[data-testid="${id}"]`)]),
          );
          let removedCount = 0;
          const observer = new MutationObserver(() => {
            for (const id of ids) {
              if (!nodes[id] || !document.contains(nodes[id])) {
                removedCount += 1;
              }
            }
          });
          observer.observe(document.body, { childList: true, subtree: true });
          window.__switchCheck = { ids, nodes, observer, getRemovedCount: () => removedCount };
        });

        // 切换到历史已绑定但未打开的项目，验证可直接查看且卡片 DOM 未被重建
        const closedBetaOption = page.getByRole("option", { name: /closed-beta/u }).first();
        await closedBetaOption.waitFor({ state: "visible" });
        await closedBetaOption.click();
        assert.match(await projectSelect.innerText(), /closed-beta/u);
        assert.equal(
          await page.getByTestId("select-team-frontend").getAttribute("data-state"),
          "checked",
        );
        // 等待后台异步 list() 刷新完成，复核全程未发生卡片卸载重建
        await page.waitForTimeout(100);
        const switchReport = await page.evaluate(() => {
          const check = window.__switchCheck;
          check.observer.disconnect();
          return {
            removedCount: check.getRemovedCount(),
            sameNodes: check.ids.every(
              (id) => check.nodes[id] === document.querySelector(`[data-testid="${id}"]`),
            ),
          };
        });
        assert.equal(switchReport.removedCount, 0);
        assert.equal(switchReport.sameNodes, true);
        await page.getByTestId("project-groups-individual").click();
        const extra = page.getByTestId("extra-role-fixture-agent");
        await extra.click();
        await page
          .locator('[data-testid="extra-role-fixture-agent"][data-state="checked"]')
          .waitFor();
        await page.getByTestId("plan-preview-toggle").click();
        await page.getByTestId("effective-plan-user:fixture-agent").waitFor();
        await page.keyboard.press("Escape");

        const configure = page.getByTestId("project-plan-configure");
        const editor = page.getByTestId("model-plan-editor");
        await configure.click();
        assert.equal(await editor.getByTestId("plan-role-user:private-agent").count(), 0);
        await editor.getByRole("button", { name: "Cancel" }).click();
        await page.getByTestId("project-groups-exclusive").click();
        assert.equal(await page.getByTestId("subagents-project-roles-card").count(), 0);
        await page.getByTestId("exclusive-role-private-agent").click();
        await page
          .locator('[data-testid="exclusive-role-private-agent"][data-state="checked"]')
          .waitFor();
        await configure.click();
        await editor.getByText(/This plan is shared/).waitFor();
        await editor.getByTestId("plan-role-user:private-agent").waitFor();
        await editor.getByTestId("plan-role-user:fixture-agent").waitFor();
        assert.equal(
          await editor.getByRole("checkbox", { name: "Select all visible" }).isChecked(),
          true,
        );
        await pickSelectOption(
          page,
          editor.getByTestId("plan-role-user:private-agent-strategy"),
          "Inherit main session",
        );
        await editor.getByRole("button", { name: "Save and apply" }).click();
        await editor.waitFor({ state: "detached" });
        await page.getByTestId("plan-preview-toggle").click();
        await page
          .getByTestId("effective-plan-user:private-agent")
          .getByText(/Inherit main session/)
          .waitFor();
        await page.keyboard.press("Escape");

        assert.match(await page.getByTestId("project-plan-select").innerText(), /closed-beta/);
        await configure.click();
        assert.equal(await editor.getByLabel("Plan name").inputValue(), "closed-beta");
        await editor.getByRole("button", { name: "Cancel" }).click();
        const group = page.getByTestId("exclusive-group-private");
        await group.click();
        await page
          .locator('[data-testid="exclusive-role-private-agent"][data-state="unchecked"]')
          .waitFor();
        await group.click();
        await page
          .locator('[data-testid="exclusive-role-private-agent"][data-state="checked"]')
          .waitFor();
        await pickSelectOption(page, projectSelect, /zebra-app/);
        assert.match(await page.getByTestId("project-plan-select").innerText(), /High Quality/);
        assert.equal(await group.isChecked(), false);
        // 仅勾选「项目专属」时，项目只启用该专属角色（退出「全部普通角色」默认集合）
        await group.click();
        await page
          .locator('[data-testid="exclusive-role-private-agent"][data-state="checked"]')
          .waitFor();
        await page.getByTestId("project-groups-teams").click();
        assert.equal(await page.getByTestId("role-teams").getByText("All regular roles").count(), 0);
        await page
          .getByTestId("effective-roles")
          .getByText("private-agent", { exact: true })
          .waitFor();
        await page.getByTestId("project-groups-exclusive").click();
        await group.click();
        await page
          .locator('[data-testid="exclusive-role-private-agent"][data-state="unchecked"]')
          .waitFor();
        // 切换项目后进入完整方案库
        await pickSelectOption(page, projectSelect, /Default workspace/u);
        assert.match(await projectSelect.innerText(), /Default workspace/u);
        await page.getByRole("button", { name: "Manage plans", exact: true }).click();
        await page.getByTestId("model-plans-list").waitFor();
        assert.equal(await page.getByTestId("context-plan-select").count(), 0);
        await page.getByRole("button", { name: "Back to project config", exact: true }).click();
        await projectSelect.waitFor({ state: "visible" });
        assert.match(await projectSelect.innerText(), /Default workspace/u);

        // 从项目配置切换回 closed-beta 跳转模型方案页应携带项目上下文，返回后仍保持原项目与选项卡
        await pickSelectOption(page, projectSelect, /closed-beta/u);
        await page.getByRole("button", { name: "Manage plans", exact: true }).click();
        await page.getByTestId("model-plans-list").getByText("High Quality").first().waitFor();
        assert.equal(await page.getByText(/Viewing project:/u).count(), 0);
        await page.getByRole("button", { name: "Back to project config", exact: true }).click();
        await projectSelect.waitFor({ state: "visible" });
        assert.match(await projectSelect.innerText(), /closed-beta/u);

        // 切换到「角色团队」与「角色管理」选项卡无横向溢出
        await page.getByTestId("subagents-top-tab-teams").click();
        await page.getByTestId("role-teams").waitFor({ state: "visible" });
        assert.equal(await page.getByTestId("global-model-plan-card").count(), 0);
        assert.equal(await page.getByTestId("plan-preview-toggle").count(), 0);
        assert.equal(await page.getByRole("button", { name: "Manage plans" }).count(), 0);
        await page.getByTestId("manage-groups-exclusive").click();
        await page.getByRole("button", { name: "New exclusive group" }).click();
        const teamDialog = page.getByRole("dialog");
        assert.ok(await teamDialog.getByTestId("team-exclusive").isChecked());
        await teamDialog.getByRole("textbox").fill("Restricted team");
        await teamDialog.getByRole("checkbox", { name: "fixture-agent" }).click();
        await teamDialog.getByRole("button", { name: "Save", exact: true }).click();
        await page.getByTestId("role-team-card-new").waitFor();
        await page.getByTestId("subagents-top-tab-plans").click();
        await page.getByLabel("Search plans").fill("High Quality");
        await page.getByTestId("model-plan-card-plan-hq").waitFor();
        assert.equal(await page.getByTestId("model-plan-card-generated").count(), 0);
        await page.getByTestId("subagents-top-tab-roles").click();
        await page.getByTestId("subagents-role-team-toolbar").waitFor({ state: "visible" });
        assert.equal(await page.getByTestId("global-model-plan-card").count(), 0);
        assert.equal(await page.getByTestId("plan-preview-toggle").count(), 0);
        assert.equal(await page.getByRole("button", { name: "Manage plans" }).count(), 0);
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          true,
        );
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
      }
    }
  },
);
