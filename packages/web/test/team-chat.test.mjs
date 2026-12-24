import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";
import { runTeamChatHubLifecycleChecks } from "./team-chat-hub-lifecycle-cases.mjs";

for (const width of [390, 1280]) {
  test(
    `team-chat full flow (quick team, 429 checkpoint resume, goal, memory vault gate, approval, bindProject, archive, permanent deletion) at ${width}px`,
    { timeout: 90000 },
    async (t) => {
      const { browser, port } = await startWorkflowProgressBrowser(t);
      const page = await browser.newPage({ viewport: { width, height: 860 } });
      const errors = [];
      page.on("pageerror", (e) => {
        errors.push(e.message);
        t.diagnostic("pageerror: " + e.message);
      });
      page.on("console", (msg) => {
        if (msg.type() === "error") t.diagnostic("console.error: " + msg.text());
      });
      page.setDefaultTimeout(15000);
      await page.goto(`http://127.0.0.1:${port}/test/fixtures/team-chat.html`);
      const el = (id) => page.getByTestId(id);

      const selectOptionByTestId = async (pageOrScope, testId, value) => {
        const trigger = pageOrScope.getByTestId(testId);
        await trigger.click();
        await page.locator(`[data-slot="select-item"]`).first().waitFor();
        const option = page.locator(`[data-slot="select-item"]`);
        const count = await option.count();
        for (let i = 0; i < count; i += 1) {
          const item = option.nth(i);
          if ((await item.getAttribute("data-radix-collection-item")) !== null) {
            const text = (await item.innerText()).trim();
            if (text === value) {
              await item.click();
              return;
            }
          }
        }
        throw new Error(`Option "${value}" not found for ${testId}`);
      };
      const selectModelOption = async (pageOrScope, testId, modelKey) => {
        await pageOrScope.getByTestId(testId).click();
        await page
          .locator(
            `[data-slot="popover-content"][data-state="open"] [data-model-option="${modelKey}"]`,
          )
          .click();
      };
      const selectSkillOption = async (pageOrScope, testId, skillName) => {
        await pageOrScope.getByTestId(testId).click();
        await page
          .locator(
            `[data-slot="popover-content"][data-state="open"] [data-skill-option="${skillName}"]`,
          )
          .click();
      };

      // 1. 一句话快速组队自动命中项目与 Worktree 隔离
      await el("team-chat-quick-input").fill(
        "给 zcode-full 的登录模块拉个后端+前端+审查小队，后端用 DeepSeek，前端用 GPT，审查用 Claude，开独立分支",
      );
      await el("team-chat-quick-submit").click();
      await el("team-chat-quick-confirm").waitFor();
      assert.equal(
        await el("quick-draft-project-select").getAttribute("data-value"),
        "local:E:/zcode-full",
      );
      assert.equal(await el("quick-draft-isolation-select").getAttribute("data-value"), "worktree");
      await el("team-chat-quick-confirm-btn").click();
      await el("team-chat-room").waitFor();
      assert.match(await el("team-room-project-badge").textContent(), /zcode-full/);

      // 2. 顶部群目标灵动岛设定阶段目标
      await el("team-goal-set-open").click();
      await el("team-goal-title-input").fill("完成登录模块重构");
      await el("team-goal-stages-input").fill("接口设计\n前后端实现");
      await el("team-goal-save-btn").click();
      await el("team-goal-capsule").waitFor();
      assert.match(await el("team-goal-capsule").textContent(), /阶段 1\/2/);

      // 3. 模拟并行委派 + 429 断点暂停 -> 换模续跑（保留已完成后端成果，不重跑后端）
      await el("team-room-input").fill("模拟限流并并行推进");
      await el("team-room-send-btn").click();
      await el("team-checkpoint-card").waitFor();
      await el("team-composer-checkpoint-banner").waitFor();
      assert.match(await el("team-checkpoint-card").innerText(), /模型限流/);
      assert.match(await el("team-checkpoint-card").innerText(), /后端工程师/);
      async function openPanel() {
        if (width < 1024) await el("team-mobile-panel-toggle").click();
        return width < 1024 ? el("team-mobile-panel-drawer") : el("team-room-right-panel");
      }
      async function verifyTaskBoard(frontendStatus) {
        const panel = await openPanel();
        const tasks = panel.getByTestId("team-panel-tab-tasks");
        await tasks.click();
        assert.match(await tasks.innerText(), /\(2\)/);
        for (const [title, owner, status] of [
          ["后端实现", "后端工程师", "done"],
          ["前端实现", "前端工程师", frontendStatus],
        ]) {
          const card = panel.getByText(title, { exact: true }).locator("../..");
          await card.getByText(owner, { exact: true }).waitFor();
          await card.getByRole("button", { name: status, exact: true }).waitFor();
        }
        await panel.getByTestId("team-panel-tab-members").click();
        if (width < 1024) await el("team-mobile-panel-close").click();
      }
      await verifyTaskBoard("blocked");
      await selectModelOption(page, "team-checkpoint-model-select", "anthropic::claude-4.5-sonnet");
      await el("team-checkpoint-switch-resume-btn").click();
      await el("team-room-timeline").locator("code", { hasText: "frontendRun=2" }).waitFor();
      await verifyTaskBoard("done");

      // 4. 再次触发 429 断点 -> 直接输入「继续」无缝接跑
      await el("team-room-input").fill("模拟限流第二轮");
      await el("team-room-send-btn").click();
      await el("team-checkpoint-card").waitFor();
      await el("team-room-input").fill("继续");
      await el("team-room-send-btn").click();
      await el("team-room-timeline").locator("code", { hasText: "frontendRun=4" }).waitFor();

      // 上一批已完成的委派不能混入 Chief 独立回合的恢复卡。旧版错误也必须可用键盘重试。
      if (width === 390) await page.setViewportSize({ width: 320, height: 860 });
      const checkpoint = el("team-checkpoint-card");
      const retry = el("team-checkpoint-retry-same-btn");
      async function pauseAt(kind) {
        await el("team-room-input").fill(`模拟断点 ${kind}`);
        await el("team-room-send-btn").click();
        await checkpoint.waitFor();
        assert.ok(await checkpoint.evaluate((card) => card.scrollWidth <= card.clientWidth));
      }
      await pauseAt("pending");
      assert.equal(await retry.isDisabled(), true);
      assert.equal(await el("team-composer-quick-continue").isDisabled(), true);
      assert.equal(await el("team-bind-project-toggle").isDisabled(), true);
      assert.equal(await el("team-remove-member-frontend").count(), 0);
      for (const kind of ["legacy", "session_unavailable", "session_not_found"]) {
        await pauseAt(kind);
        if (kind === "legacy") {
          assert.equal(await el("team-bind-project-toggle").isEnabled(), true);
          assert.equal(await el("team-remove-member-frontend").count(), 1);
          await el("team-room-back-btn").click();
          const hubCard = page.locator('[data-testid^="team-room-card-"]').first();
          await hubCard.getByText("成员会话暂时不可用").waitFor();
          assert.doesNotMatch(await hubCard.innerText(), /限流|429|换模/);
          await hubCard.getByRole("button", { name: "查看断点" }).click();
          await checkpoint.waitFor();
        }
        const content = await checkpoint.innerText();
        assert.match(content, /会话/);
        assert.match(content, /原会话.*工作树/);
        assert.doesNotMatch(content, /限流|429|换模|后端工程师|前端工程师/);
        assert.equal(await el("team-checkpoint-model-select").count(), 0);
        assert.equal(await el("team-checkpoint-switch-resume-btn").count(), 0);
        assert.equal(await checkpoint.getByRole("checkbox").count(), 0);
        const recover = checkpoint.getByRole("button", { name: "重试恢复会话" });
        if (kind === "session_not_found") {
          await recover.press("Enter");
          await page.getByText("无法提交重试请求，请稍后重试。").waitFor();
          assert.equal(await recover.isEnabled(), true);
        }
        await recover.press("Enter");
        await checkpoint.waitFor({ state: "detached" });
        await el("team-room-timeline").getByText("仅重试", { exact: true }).last().waitFor();
      }
      assert.equal(await el("team-room-timeline").getByText("仅重试", { exact: true }).count(), 3);
      await pauseAt("execution_error");
      assert.match(await checkpoint.innerText(), /执行失败/);
      assert.doesNotMatch(await checkpoint.innerText(), /会话|限流|429/);
      await retry.click();
      await checkpoint.waitFor({ state: "detached" });
      await pauseAt("stagnant");
      assert.match(await checkpoint.innerText(), /无进展/);
      assert.doesNotMatch(await checkpoint.innerText(), /失败|限流|429|换模/);
      assert.equal(await el("team-checkpoint-model-select").count(), 0);
      await el("team-composer-quick-continue").press("Enter");
      await checkpoint.waitFor({ state: "detached" });
      await pauseAt("mixed");
      assert.match(await checkpoint.innerText(), /Chief.*会话/);
      assert.match(await checkpoint.innerText(), /前端工程师.*限流/);
      assert.equal(await checkpoint.getByRole("checkbox").count(), 0);
      await selectModelOption(page, "team-checkpoint-model-select", "openai::gpt-5.3");
      await el("team-checkpoint-switch-resume-btn").press("Enter");
      await el("team-room-timeline").getByText("换模对象 frontend gpt-5.3").waitFor();
      await checkpoint.waitFor({ state: "detached" });
      if (width === 390) await page.setViewportSize({ width, height: 860 });

      // 4.5 群聊输入框权限模式下拉（支持切到「完全访问」）
      await el("team-permission-mode-trigger").click();
      await el("team-permission-mode-item-yolo").click();
      assert.equal(
        await el("team-permission-mode-trigger").getAttribute("data-permission-mode"),
        "yolo",
      );

      // 4.6 实时执行状态与流式气泡（完成后自动清除占位气泡并落库最终回复）
      await el("team-room-input").fill("模拟流式分析");
      await el("team-room-send-btn").click();
      const liveBubble = el("team-live-turn-chief");
      await liveBubble.waitFor();
      assert.equal(await liveBubble.getAttribute("data-live-phase"), "streaming");
      assert.match(await liveBubble.textContent(), /正在分析仓库结构与变更/);
      await el("team-room-timeline").getByText("流式分析完成。").waitFor();
      await liveBubble.waitFor({ state: "detached" });

      // 5. 群内高风险审批卡片批准（同时验证「始终允许」按钮存在）
      await el("team-room-input").fill("模拟审批推送分支");
      await el("team-room-send-btn").click();
      await page.locator('[data-testid^="team-approval-approve-always-"]').first().waitFor();
      const approveBtn = page.locator('[data-testid^="team-approval-approve-"]').first();
      await approveBtn.waitFor();
      await approveBtn.click();
      await page.getByText("审批已通过并继续执行").waitFor();

      // 5.5 群聊输入框复用 chat-prompt-shell 壳子并支持图片附件上传与时间线缩略图渲染
      await page.locator('[data-testid="team-room-composer"] .chat-prompt-shell').waitFor();
      const tinyPngBase64 =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2d8AAAAASUVORK5CYII=";
      await el("team-room-file-input").setInputFiles({
        name: "design-spec.png",
        mimeType: "image/png",
        buffer: Buffer.from(tinyPngBase64, "base64"),
      });
      await el("team-composer-attachments").waitFor();
      await el("team-room-input").fill("附上最新设计图");
      await el("team-room-send-btn").click();
      await el("team-room-timeline").locator('img[alt="design-spec.png"]').waitFor();

      // 6. 右侧面板（390px 通过抽屉打开）：Git 实时状态 + 在线改主模/429备选 + 动态加/删自定义角色 + 已装 Skill 选单 + 任务板 + 记忆凭据硬拦截
      const panelScope = await openPanel();
      await panelScope.getByTestId("team-room-git-card").waitFor();
      assert.match(
        await panelScope.getByTestId("team-room-git-branch").textContent(),
        /feat\/login-worktree/,
      );
      assert.match(await panelScope.getByTestId("team-room-git-changes").textContent(), /3/);
      await selectModelOption(panelScope, "team-member-model-select-backend", "openai::gpt-5.3");
      await selectModelOption(
        panelScope,
        "team-member-fallback-select-backend",
        "anthropic::claude-4.5-sonnet",
      );
      await selectSkillOption(panelScope, "team-member-skill-select-backend", "tdd-workflow");
      await panelScope.getByTestId("team-member-card-backend").getByText("tdd-workflow").waitFor();
      await panelScope.getByTestId("team-add-member-toggle").click();
      await panelScope.getByTestId("team-add-member-role-select").click();
      await page.locator('[data-slot="select-item"]').filter({ hasText: "sec_auditor" }).click();
      await panelScope.getByTestId("team-add-member-confirm-btn").click();
      await panelScope.getByTestId("team-member-card-sec_auditor").waitFor();
      await panelScope.getByTestId("team-remove-member-sec_auditor").click();
      await panelScope.getByTestId("team-member-card-sec_auditor").waitFor({ state: "detached" });
      await panelScope.getByTestId("team-panel-tab-tasks").click();
      await panelScope.getByTestId("team-add-task-input").fill("补齐单测覆盖");
      await panelScope.getByTestId("team-add-task-btn").click();
      await panelScope.getByText("补齐单测覆盖").waitFor();

      await panelScope.getByTestId("team-panel-tab-memory").click();
      await panelScope.getByTestId("team-memory-title-input").fill("密钥");
      await panelScope
        .getByTestId("team-memory-content-input")
        .fill("api_key=sk-1234567890abcdefghijklmnop");
      await panelScope.getByTestId("team-memory-save-btn").click();
      await panelScope.getByTestId("team-memory-error").waitFor();

      await panelScope.getByTestId("team-memory-title-input").fill("代码规范");
      await panelScope.getByTestId("team-memory-content-input").fill("提交前执行 pnpm typecheck");
      await panelScope.getByTestId("team-memory-save-btn").click();
      await panelScope.getByText("提交前执行 pnpm typecheck").waitFor();

      if (width < 1024) {
        await el("team-mobile-panel-close").click();
      }

      // 7. 返回工作台 -> 自定义拉自由群 + 自定义角色 -> 群内中途挂载项目
      await el("team-room-back-btn").click();
      await el("team-chat-open-builder").click();
      await el("team-chat-builder").waitFor();
      assert.equal(await el("team-builder-isolation-select").getAttribute("data-value"), "shared");
      await el("team-builder-name-input").fill("个人博客自由小队");
      await selectOptionByTestId(
        page,
        "team-builder-project-select",
        "暂不绑定项目（自由群，群内随时可挂载）",
      );
      await el("team-builder-add-custom-role-toggle").click();
      await el("team-builder-custom-role-name").fill("增长顾问");
      await el("team-builder-custom-role-confirm").click();
      await el("team-builder-create-btn").click();
      await el("team-chat-room").waitFor();
      assert.match(await el("team-room-project-badge").textContent(), /自由群/);

      if (width < 1024) {
        await el("team-mobile-panel-toggle").click();
        await el("team-mobile-panel-drawer").waitFor();
      }
      const freePanel = width < 1024 ? el("team-mobile-panel-drawer") : el("team-room-right-panel");
      await freePanel.getByTestId("team-bind-project-toggle").click();
      await freePanel.getByTestId("team-bind-project-select").click();
      await page.locator('[data-slot="select-item"]').filter({ hasText: "ProtoScope" }).click();
      await freePanel.getByTestId("team-bind-project-confirm").click();
      await page.getByText(/仍有任务在执行.*其他窗口.*先停止/).waitFor();
      assert.match(await el("team-room-project-badge").textContent(), /自由群/);
      await freePanel.getByTestId("team-bind-project-confirm").click();
      if (width < 1024) {
        await el("team-mobile-panel-close").click();
      }
      assert.match(await el("team-room-project-badge").textContent(), /ProtoScope/);
      assert.match(await el("team-room-project-badge").textContent(), /第 2 段/);

      await runTeamChatHubLifecycleChecks(page, width);

      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
        false,
      );
      assert.deepEqual(errors, []);
    },
  );
}
