import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

export async function runWorktreeFlexibilityCases({ t, page, url, calls }) {
  await t.test("工作树完整管理：新分支名与起点分别保存且仅改变草稿", async () => {
    await page.goto(url, { waitUntil: "networkidle", timeout: 45000 });
    await page.getByTestId("draft-execution-mode").click();
    await page.getByRole("option", { name: "独立工作树", exact: true }).click();
    await page.getByTestId("worktree-base-trigger").click();
    const picker = page.locator('[data-testid="worktree-base-picker"][data-state="open"]');
    await picker.getByText("L-GO", { exact: true }).click();
    await page.getByTestId("worktree-base-trigger").click();
    await picker.getByTestId("worktree-new-branch").fill("xx");
    await picker.getByTestId("worktree-new-branch").press("Enter");
    assert.match(await page.getByTestId("worktree-base-trigger").innerText(), /L-GO.*xx/);
    assert.equal(
      (await calls()).some((call) =>
        ["prepare", "switchBranch", "createBranch"].includes(call.method),
      ),
      false,
    );
  });
  await t.test("工作树完整管理：输入标签基线并回车仅改变草稿", async () => {
    await page.goto(url, { waitUntil: "networkidle", timeout: 45000 });
    await page.getByTestId("draft-execution-mode").click();
    await page.getByRole("option", { name: "独立工作树", exact: true }).click();
    await page.getByTestId("worktree-base-trigger").click();
    const customBase = page.getByTestId("worktree-custom-base");
    const baseRef = page.getByTestId("worktree-base-ref");
    await customBase.press("Enter");
    await baseRef.fill("refs/tags/v1");
    await customBase.press("Space");
    await baseRef.waitFor({ state: "hidden" });
    await customBase.press("Space");
    assert.equal(await baseRef.inputValue(), "refs/tags/v1");
    await baseRef.press("Enter");
    assert.match(await page.getByTestId("worktree-base-trigger").innerText(), /refs\/tags\/v1/);
    assert.equal(
      (await calls()).some((call) => ["prepare", "switchBranch"].includes(call.method)),
      false,
    );
  });
  await t.test("工作树完整管理：恢复中断后继续同一请求且重开保留错误", async () => {
    await page.goto(`${url}?scenario=management&restoreInterrupted`, {
      waitUntil: "networkidle",
      timeout: 45000,
    });
    await page.getByText("fixture-restore-interrupted", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "继续恢复", exact: true }).click();
    await page.getByRole("button", { name: "保存快照并释放目录", exact: true }).waitFor();
    assert.equal(
      (await calls()).find((call) => call.method === "restore").params.requestId,
      "original-restore",
    );
  });
  await t.test("工作树完整管理：独立创建选择起点和准备且预览不执行", async () => {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${url}?scenario=creation`, { waitUntil: "networkidle", timeout: 45000 });
      await page.getByTestId("worktree-create-branch").fill("feature/manual");
      const base = page.getByTestId("worktree-create-base");
      await base.fill("refs/tags/manual");
      const refs = page.getByRole("button", { name: "选择起点", exact: true });
      await refs.click();
      await page.keyboard.press("Escape");
      await refs.waitFor();
      assert.equal(await base.inputValue(), "refs/tags/manual");
      await refs.click();
      await page.getByRole("option", { name: /v1/ }).click();
      assert.equal(await base.inputValue(), "refs/tags/v1");
      await page.getByRole("button", { name: "目录与高级选项", exact: true }).press("Enter");
      await page.getByTestId("worktree-create-root").fill("/custom/trees");
      await page.getByTestId("worktree-create-directory").fill("manual");
      await page.getByTestId("worktree-setup-mode").click();
      await page.getByRole("option", { name: "仅创建目录", exact: true }).click();
      await page.getByTestId("worktree-create-submit").click();
      await page.getByTestId("worktree-create-preview").waitFor();
      assert.equal(
        (await calls()).some((call) => call.method === "createWorkspace"),
        false,
      );
      if (process.env.LCODE_TEST_ARTIFACT_DIR) {
        await mkdir(process.env.LCODE_TEST_ARTIFACT_DIR, { recursive: true });
        await page.screenshot({
          path: join(process.env.LCODE_TEST_ARTIFACT_DIR, `worktree-create-${width}.png`),
          fullPage: true,
        });
      }
      await page.getByTestId("worktree-create-confirm").click();
      await page.getByTestId("worktree-create-success").waitFor();
      const request = (await calls()).find((call) => call.method === "createWorkspace").params;
      assert.equal(request.branchName, "feature/manual");
      assert.equal(request.baseRef, "refs/tags/v1");
      assert.deepEqual(request.setupCommands, []);
      assert.equal(request.directoryName, "manual");
      assert.equal("taskId" in request, false);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
    }
  });
  await t.test("工作树完整管理：创建失败后重开管理页仍能重试原请求", async () => {
    await page.goto(`${url}?scenario=management&creationInterrupted`, {
      waitUntil: "networkidle",
      timeout: 45000,
    });
    await page.getByTestId("worktree-create-recovery").waitFor();
    await page.reload({ waitUntil: "networkidle" });
    await page
      .getByTestId("worktree-create-recovery")
      .getByRole("button", { name: "重试原请求", exact: true })
      .click();
    await page.getByTestId("worktree-create-recovery").waitFor({ state: "detached" });
    const request = (await calls()).find((call) => call.method === "createWorkspace").params;
    assert.equal(request.requestId, "original-create");
    assert.equal(request.retrySetup, true);
    assert.deepEqual(request.setupCommands, ["fixture command"]);
  });
  await t.test("工作树完整管理：外部接入只登记选择的目录", async () => {
    await page.goto(`${url}?scenario=creation&english`, {
      waitUntil: "networkidle",
      timeout: 45000,
    });
    await page.getByTestId("worktree-create-kind").click();
    await page.getByRole("option", { name: "Attach existing worktree", exact: true }).click();
    await page.getByRole("button", { name: "Choose a checkout path", exact: true }).click();
    await page.getByRole("option", { name: /external/ }).click();
    assert.equal(await page.getByTestId("worktree-attach-path").inputValue(), "/fixture/external");
    await page.getByTestId("worktree-create-submit").click();
    await page.getByTestId("worktree-create-confirm").click();
    await page.getByTestId("worktree-create-success").waitFor();
    assert.equal(
      (await calls()).find((call) => call.method === "attachWorkspace").params.checkoutPath,
      "/fixture/external",
    );
    assert.equal(
      (await calls()).some((call) => ["archive", "prepare"].includes(call.method)),
      false,
    );
  });
}
