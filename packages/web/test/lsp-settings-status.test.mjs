import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test("语言服务器设置保留已知授权并只切换已确认的目录", { timeout: 120_000 }, async (t) => {
  const { browser, port, diagnostics } = await startWorkflowProgressBrowser(t);
  const errors = [];
  for (const [width, lang, theme] of [
    [1280, "zh", "zai-dark"],
    [390, "en", "zai-light"],
  ]) {
    const en = lang === "en";
    const page = await browser.newPage({ viewport: { width, height: 980 } });
    page.setDefaultTimeout(15_000);
    page.on("pageerror", (error) => errors.push(error.message));
    const query = `lsp&combination&multiProjects&ready&lang=${lang}&theme=${theme}`;
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/settings-entry.html?${query}`);
    await page.getByTestId("task-settings-button").click();
    await page
      .getByRole("button", { name: en ? "Language servers" : "语言服务器", exact: true })
      .click();
    const panel = page.getByTestId("lsp-settings");
    const report = (detail) =>
      page.evaluate((detail) => {
        window.dispatchEvent(new CustomEvent("push-lsp-primary-status", { detail }));
      }, detail);
    const writes = () => page.evaluate(() => Number(document.body.dataset.lspUpdates ?? 0));
    const projects = panel.getByTestId("lsp-tab-projects");
    const card = panel.getByTestId("lsp-project-card-project-combination:fixture");
    const batch = card.getByTestId("lsp-project-batch-project-combination:fixture");
    const toggle = card.getByTestId("lsp-project-toggle-project-combination:fixture");
    await projects.click();
    await toggle.press("Enter");
    const standby = card.getByText(en ? /Authorized · Standby/ : /已授权 · 待命/);
    await standby.waitFor();
    assert.match(await batch.innerText(), en ? /Enable all/ : /全部开启/);

    // 夹具 Host 的动态读取失败，主目录快照仍可用。仅撤销该目录，不能误写另一个成员。
    await report({ failLiveStatuses: true });
    await card
      .getByText(en ? /Authorized · Runtime status unknown/ : /已授权 · 运行状态未知/)
      .waitFor();
    assert.equal(await standby.count(), 0);
    assert.equal(await writes(), 0);
    assert.match(await batch.innerText(), en ? /Disable all/ : /全部关闭/);
    assert.equal(await panel.getByTestId("lsp-project-batch-proj-chromium").isDisabled(), true);
    assert.equal(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true);
    await batch.press("Space");
    await card
      .getByText(en ? /Not authorized · Runtime status unknown/ : /未授权 · 运行状态未知/)
      .waitFor();
    assert.equal(await writes(), 1);
    await panel.getByTestId("lsp-tab-builtIn").click();
    const typescript = panel.getByTestId("lsp-server-typescript");
    assert.equal(await panel.getByTestId("lsp-goto-projects").count(), 0);
    assert.match(await typescript.innerText(), en ? /Authorization unknown/ : /授权未知/);
    await panel.getByTestId("lsp-auth-unknown-notice").waitFor();
    await report({ failLiveStatuses: false });
    await panel.getByTestId("lsp-goto-projects").click();
    assert.equal(await writes(), 1);
    await batch.click();
    await toggle.getByText(/2\/2/).waitFor();
    assert.equal(await writes(), 3);

    // 全局关闭不撤销授权。再次开启只需一条总开关命令。
    await report({ enabled: false });
    await toggle.getByText(/0\/2/).waitFor();
    await batch.click();
    await toggle.getByText(/2\/2/).waitFor();
    assert.equal(await writes(), 4);
    await batch.click();
    await toggle.getByText(/0\/2/).waitFor();
    assert.equal(await writes(), 6);
    await page.close();
  }
  assert.deepEqual(errors, [], diagnostics());
});
