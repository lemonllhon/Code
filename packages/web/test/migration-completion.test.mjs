import assert from "node:assert/strict";
import test from "node:test";
import { mkdir } from "node:fs/promises";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "Codex/Claude 第 5 步来源一致，完成迁移后真实侧栏项目及会话可打开并重载",
  { timeout: 180000 },
  async (t) => {
    const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
    for (const [width, english, existing, provider] of [
      [1280, false, false, "Codex"],
      [390, true, true, "Codex"],
      [1280, true, true, "Claude Code"],
    ]) {
      const page = await browser.newPage({ viewport: { width, height: 1000 } });
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.goto(
          `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html?migration&desktop&${existing ? "existing&" : ""}${english ? "english&theme=zai-dark" : "theme=zai-light"}`,
        );
        await page.getByRole("button", { name: "Open migration fixture", exact: true }).click();
        await page.getByTestId("session-migration-source").click();
        await page.getByRole("option", { name: provider, exact: true }).click();
        await page
          .getByRole("button", { name: english ? "Scan sessions" : "扫描候选会话", exact: true })
          .click();
        await page.getByText("Imported multi-folder project", { exact: true }).waitFor();
        await page
          .getByRole("dialog")
          .getByRole("button", { name: english ? "Clear all" : "取消全选", exact: true })
          .waitFor();
        for (let step = 0; step < 4; step++)
          await page
            .getByRole("button", { name: english ? "Continue" : "继续", exact: true })
            .click();
        const source =
          provider === "Codex" ? "/fixture/custom-codex/AGENTS.md" : "/fixture/.claude/CLAUDE.md";
        await page.getByText(source, { exact: true }).waitFor();
        const title =
          provider === "Codex"
            ? english
              ? "Copy AGENTS.md to AGENTS.md"
              : "复制 AGENTS.md 到 AGENTS.md"
            : "Copy CLAUDE.md to AGENTS.md";
        await page.getByText(title, { exact: true }).waitFor();
        await page
          .getByRole("button", { name: english ? "Begin migration" : "开始迁移", exact: true })
          .click();
        await page
          .getByRole("dialog", {
            name: english ? "Overwrite default AGENTS.md?" : "覆盖默认 AGENTS.md？",
            exact: true,
          })
          .getByText(source, { exact: false })
          .waitFor();
        await page.getByTestId("confirm-dialog-confirm").click();
        await page
          .getByText(english ? "Migration complete" : "迁移完成", { exact: true })
          .waitFor();
        const copies = await page.evaluate(() => window.__migrationCompletion.copies);
        assert.equal(copies.length, 1);
        assert.equal(copies[0].request.provider, provider === "Codex" ? "codex" : "claude");
        assert.equal(copies[0].result.sourcePath, source);
        assert.equal(copies[0].result.targetPath, "/fixture/.lcode/AGENTS.md");
        await page
          .getByRole("button", { name: english ? "Start using LCode" : "开始使用", exact: true })
          .click();
        await page.getByRole("dialog").waitFor({ state: "detached" });
        const projectName = existing
          ? "Existing mixed migration project"
          : "Imported multi-folder project";
        await page.getByText(projectName, { exact: true }).waitFor();
        if (!(await page.getByText("Migrated back-1", { exact: true }).isVisible()))
          await page.getByText(projectName, { exact: true }).click();
        await page.getByText("Migrated back-1", { exact: true }).click();
        const selected = await page.evaluate(() => window.__sidebarOrganization.facts.selected);
        assert.match(selected, /\/fixture\/repo:imported-back-1:/);
        const saved = await page.evaluate(() =>
          JSON.parse(localStorage.getItem("sidebar-fixture-projects")),
        );
        assert.deepEqual(saved.projectDefinitions.projects[0].sourceFolderPaths, [
          "/fixture/repo",
          "/fixture/backend",
        ]);
        if (existing)
          assert.equal(
            saved.projectDefinitions.projects[0].members.filter(
              (member) => member.source?.kind === "remote",
            ).length,
            1,
          );
        await mkdir(".artifacts/migration-completion", { recursive: true });
        await page.screenshot({
          path: `.artifacts/migration-completion/sidebar-${width}-${provider.replaceAll(" ", "-")}.png`,
          animations: "disabled",
        });
        await page.reload();
        await page.getByText(projectName, { exact: true }).waitFor();
        await page.getByText("Migrated back-1", { exact: true }).waitFor();
        assert.deepEqual(errors, [], diagnostics());
      } finally {
        await page.close();
      }
    }
  },
);

test("来源切换忽略迟到检测，缺失 Codex 不回退到 Claude", { timeout: 90000 }, async (t) => {
  const { browser, port } = await startWorkflowProgressBrowser(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  page.setDefaultTimeout(15000);
  try {
    const url = `http://127.0.0.1:${port}/test/fixtures/sidebar-organization.html?migration&agents-probe&english`;
    await page.goto(url);
    await page.getByText("/fixture/.claude/CLAUDE.md", { exact: true }).waitFor();
    await page.evaluate(() => {
      window.__migrationCompletion.hold = true;
    });
    await page.getByRole("button", { name: "Use Codex", exact: true }).click();
    await page.waitForFunction(() =>
      window.__migrationCompletion.requests.some((request) => request.provider === "codex"),
    );
    assert.equal(
      await page.getByRole("button", { name: "Copy selected", exact: true }).isDisabled(),
      true,
    );
    await page.getByRole("button", { name: "Use Claude", exact: true }).click();
    await page.evaluate(() => window.__migrationCompletion.release("claude"));
    await page.getByText("/fixture/.claude/CLAUDE.md", { exact: true }).waitFor();
    await page.evaluate(() => window.__migrationCompletion.release("codex"));
    await page.getByRole("button", { name: "Copy selected", exact: true }).click();
    assert.equal(
      (await page.evaluate(() => window.__migrationCompletion.copies))[0].request.provider,
      "claude",
    );
    await page.goto(`${url}&missing`);
    await page.getByRole("button", { name: "Use Codex", exact: true }).click();
    await page.getByText(/Could not find \/fixture\/custom-codex\/AGENTS.md/).waitFor();
    assert.equal(
      await page.getByRole("button", { name: "Copy selected", exact: true }).isDisabled(),
      true,
    );
    assert.deepEqual(await page.evaluate(() => window.__migrationCompletion.copies), []);
  } finally {
    await page.close();
  }
});
