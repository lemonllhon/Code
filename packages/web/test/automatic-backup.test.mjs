import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";
test(
  "automatic backup tabs, selected providers, restore preview, deletion and mobile layouts",
  { timeout: 180_000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(15_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/automatic-backup.html`);
    const gitPanel = page.getByTestId("backup-lifecycle-git");
    const backupNow = gitPanel.getByRole("button", { name: "立即备份", exact: true });
    await backupNow.waitFor();
    assert.equal(await backupNow.count(), 1);
    assert.equal(await gitPanel.locator('input[name="accessKeyId"]').count(), 0);
    await page.getByRole("tab", { name: "管理", exact: true }).click();
    const management = page.getByTestId("backup-management");
    await management.getByTestId("git-backup-bucket").fill("shared-backup-bucket");
    await management.getByTestId("backup-connection-save").click();
    await management.getByRole("status").filter({ hasText: "配置已保存" }).waitFor();
    await management.getByRole("tab", { name: "MinIO", exact: true }).click();
    await management.getByTestId("git-backup-minio-endpoint").fill("https://storage.example:9000");
    await management.getByTestId("git-backup-minio-accessKeyId").fill("FIXTURE_MINIO");
    await management.getByTestId("git-backup-minio-accessKeySecret").fill("fixture-secret");
    await management.getByTestId("git-backup-minio-bucket").fill("shared-minio-bucket");
    await management.getByTestId("backup-connection-save").click();
    await management.getByRole("status").filter({ hasText: "配置已保存" }).waitFor();
    await management
      .getByLabel("Host 本地备份目录", { exact: true })
      .fill("/fixture/shared-backups");
    await management.getByRole("button", { name: "保存公共设置", exact: true }).click();
    await management.getByRole("status").filter({ hasText: "备份策略已保存" }).waitFor();
    await page.getByRole("tab", { name: "供应商备份", exact: true }).click();
    const panel = page.getByTestId("backup-lifecycle-providers");
    assert.equal(await panel.locator('input[name="accessKeyId"]').count(), 0);
    assert.equal(await panel.getByLabel("恢复工具包密码（至少 8 位）").count(), 0);
    await panel.getByRole("checkbox", { name: "MinIO", exact: true }).click();
    await panel.getByRole("spinbutton", { name: "检查间隔（分钟）", exact: true }).fill("90");
    await page.getByRole("tab", { name: "管理", exact: true }).click();
    await management.getByLabel("Host 本地备份目录", { exact: true }).fill("/fixture/common-saved");
    await management.getByRole("button", { name: "保存公共设置", exact: true }).click();
    await page.waitForFunction(
      () =>
        JSON.parse(document.querySelector("#accepted-policy").textContent).localDirectory ===
        "/fixture/common-saved",
    );
    assert.equal(
      JSON.parse(await page.locator("#accepted-policy").textContent()).providers.intervalMinutes,
      30,
    );
    await management
      .getByLabel("Host 本地备份目录", { exact: true })
      .fill("/fixture/common-unsaved");
    await page.getByRole("tab", { name: "供应商备份", exact: true }).click();
    assert.equal(
      await panel.getByRole("spinbutton", { name: "检查间隔（分钟）", exact: true }).inputValue(),
      "90",
    );
    await panel.getByRole("button", { name: "保存策略", exact: true }).click();
    await panel.getByRole("status").filter({ hasText: "备份策略已保存" }).waitFor();
    await page.waitForFunction(
      () =>
        JSON.parse(document.querySelector("#accepted-policy").textContent).providers
          .intervalMinutes === 90,
    );
    assert.equal(
      JSON.parse(await page.locator("#accepted-policy").textContent()).localDirectory,
      "/fixture/common-saved",
    );
    await page.getByRole("tab", { name: "管理", exact: true }).click();
    assert.equal(
      await management.getByLabel("Host 本地备份目录", { exact: true }).inputValue(),
      "/fixture/common-unsaved",
    );
    await management.getByRole("button", { name: "放弃策略修改并重新读取", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector(
          '[data-testid="backup-management"] input[placeholder="留空使用 Host 默认目录"]',
        ).value === "/fixture/common-saved",
    );
    await page.getByRole("tab", { name: "供应商备份", exact: true }).click();
    await panel.getByRole("button", { name: "立即备份", exact: true }).click();
    await panel.getByRole("status").filter({ hasText: "备份完成" }).first().waitFor();
    assert.equal(await panel.getByTestId("backup-version").count(), 1);
    await panel.getByRole("button", { name: "立即备份", exact: true }).click();
    await panel.getByRole("status").filter({ hasText: "无变化" }).first().waitFor();
    assert.equal(await panel.getByTestId("backup-version").count(), 1);
    await panel.getByRole("checkbox", { name: "只备份勾选项", exact: true }).click();
    await panel.getByRole("checkbox", { name: "Fixture One", exact: true }).click();
    await panel.getByRole("button", { name: "立即备份", exact: true }).click();
    await panel.getByTestId("backup-version").filter({ hasText: "部分范围" }).waitFor();
    await panel
      .getByTestId("backup-version")
      .first()
      .getByRole("button", { name: "还原", exact: true })
      .click();
    const restoreDialog = page.getByRole("dialog");
    const restoreHeading = restoreDialog.getByRole("heading");
    const preview = restoreDialog.getByRole("button", { name: "预览还原", exact: true });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 290 });
    const body = restoreDialog.locator('[data-slot="dialog-body"]');
    await body.waitFor();
    const [headingBefore, previewBefore] = await Promise.all([
      restoreHeading.boundingBox(),
      preview.boundingBox(),
    ]);
    assert.ok(headingBefore.y >= 0);
    assert.ok(previewBefore.y + previewBefore.height <= 290);
    await body.evaluate((node) => (node.scrollTop = node.scrollHeight));
    assert.ok(await body.evaluate((node) => node.scrollTop > 0));
    assert.deepEqual(await restoreHeading.boundingBox(), headingBefore);
    assert.deepEqual(await preview.boundingBox(), previewBefore);
    await preview.click();
    await page.setViewportSize({ width: 1280, height: 900 });
    const confirmation = page.getByRole("dialog");
    await confirmation.getByRole("heading", { name: "确认还原" }).waitFor();
    assert.equal(await page.locator("#restored-count").innerText(), "0");
    await confirmation.getByRole("button", { name: "确认还原", exact: true }).click();
    await panel.getByRole("status").filter({ hasText: "还原完成" }).waitFor();
    assert.equal(await page.locator("#restored-count").innerText(), "1");
    await panel
      .getByTestId("backup-version")
      .first()
      .getByRole("button", { name: "删除副本", exact: true })
      .click();
    await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
    assert.equal(await panel.getByTestId("backup-version").count(), 2);
    await panel
      .getByTestId("backup-version")
      .first()
      .getByRole("button", { name: "删除副本", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "确认删除备份副本", exact: true })
      .click();
    await panel.getByRole("status").filter({ hasText: "已删除" }).waitFor();
    assert.equal(await panel.getByTestId("backup-version").count(), 1);
    await page.getByRole("tab", { name: "管理", exact: true }).click();
    assert.equal(
      await management.getByLabel("Host 本地备份目录", { exact: true }).inputValue(),
      "/fixture/common-saved",
    );
    await management.getByLabel("导入恢复工具包", { exact: true }).setInputFiles({
      name: "oversized.json",
      mimeType: "application/json",
      buffer: Buffer.alloc(1024 * 1024 + 1),
    });
    await management.getByRole("alert").filter({ hasText: "exceeds the size limit" }).waitFor();
    await management.getByTestId("git-backup-minio-bucket").fill("unfinished-minio-draft");
    await page.getByRole("tab", { name: "Git 备份", exact: true }).click();
    await gitPanel.getByTestId("git-backup-interval").fill("45");
    await gitPanel.getByRole("button", { name: "保存计划", exact: true }).click();
    await gitPanel.getByRole("status").filter({ hasText: "配置已保存" }).waitFor();
    assert.equal(
      await gitPanel.getByRole("checkbox", { name: "MinIO", exact: true }).isChecked(),
      false,
    );
    await page.getByRole("tab", { name: "管理", exact: true }).click();
    assert.equal(
      await management.getByTestId("git-backup-minio-bucket").inputValue(),
      "unfinished-minio-draft",
    );
    await management.getByRole("button", { name: "放弃修改", exact: true }).click();
    assert.equal(
      await management.getByTestId("git-backup-minio-bucket").inputValue(),
      "shared-minio-bucket",
    );
    await page.getByRole("tab", { name: "供应商备份", exact: true }).click();
    assert.equal(
      await panel.getByRole("checkbox", { name: "MinIO", exact: true }).isChecked(),
      true,
    );
    await panel.getByRole("button", { name: "读取版本", exact: true }).click();
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="backup-lifecycle-providers"] button')?.disabled,
    );
    const directory = fileURLToPath(
      new URL("../../../.lcode/component-quality/automatic-backup/", import.meta.url),
    );
    await mkdir(directory, { recursive: true });
    for (const width of [1280, 390])
      for (const theme of ["zai-dark", "zai-light"]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((theme) => {
          document.documentElement.className = `${theme === "zai-dark" ? "dark " : ""}theme-${theme}`;
        }, theme);
        for (const [tab, label] of [
          ["git", "Git 备份"],
          ["providers", "供应商备份"],
          ["management", "管理"],
        ]) {
          await page.getByRole("tab", { name: label, exact: true }).click();
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          assert.equal(
            await page
              .locator(
                'main select, main input[type="file"]:not([data-slot="input"]), main button:not([data-slot])',
              )
              .count(),
            0,
          );
          await page.screenshot({
            path: `${directory}/${width}-${theme}-${tab}.png`,
            fullPage: true,
            animations: "disabled",
          });
        }
      }
    await page.getByRole("combobox", { name: "Language" }).click();
    await page.getByRole("option", { name: "English", exact: true }).click();
    await page.getByRole("tab", { name: "Provider backup", exact: true }).click();
    await page
      .getByTestId("backup-lifecycle-providers")
      .getByRole("button", { name: "Back up now", exact: true })
      .waitFor();
    assert.deepEqual(errors, []);
    await page.close();
    for (const host of ["remote", "disconnected"]) {
      const remotePage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      remotePage.setDefaultTimeout(15_000);
      remotePage.on("pageerror", (error) => errors.push(error.message));
      await remotePage.goto(
        `http://127.0.0.1:${port}/test/fixtures/automatic-backup.html?host=${host}`,
      );
      await remotePage
        .getByTestId("backup-lifecycle-git")
        .getByRole("button", { name: "管理存储与密钥", exact: true })
        .click();
      const management = remotePage.getByTestId("backup-management");
      assert.match(
        await management.getByRole("combobox", { name: "管理范围", exact: true }).innerText(),
        /Git 执行 Host/,
      );
      if (host === "remote") {
        assert.equal(
          await management.getByTestId("git-backup-bucket").inputValue(),
          "remote-backup-bucket",
        );
        await management.getByTestId("git-backup-bucket").fill("remote-updated-bucket");
        await management.getByTestId("backup-connection-save").click();
        await management.getByRole("status").filter({ hasText: "配置已保存" }).waitFor();
      } else {
        assert.equal(await management.getByTestId("git-backup-bucket").count(), 0);
        await management.getByRole("status").waitFor();
      }
      await management.getByRole("combobox", { name: "管理范围", exact: true }).click();
      await remotePage
        .getByRole("option", { name: "本机（供应商与本地 Git）", exact: true })
        .click();
      assert.equal(
        await management.getByTestId("git-backup-bucket").inputValue(),
        "fixture-backup-bucket",
      );
      await management.getByRole("combobox", { name: "管理范围", exact: true }).click();
      await remotePage.getByRole("option", { name: "Git 执行 Host", exact: true }).click();
      if (host === "remote")
        assert.equal(
          await management.getByTestId("git-backup-bucket").inputValue(),
          "remote-updated-bucket",
        );
      else assert.equal(await management.getByTestId("git-backup-bucket").count(), 0);
      await remotePage.close();
    }
    assert.deepEqual(errors, []);
  },
);
