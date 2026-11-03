import assert from "node:assert/strict";
import test from "node:test";
import { startWorkflowProgressBrowser } from "./workflow-execution-progress-browser.mjs";

test(
  "MCP form saves separate budgets and policies, and failed calls show server details",
  { timeout: 120000 },
  async (t) => {
    const { browser, port } = await startWorkflowProgressBrowser(t);
    const page = await browser.newPage({ viewport: { width: 390, height: 840 } });
    await page.goto(`http://127.0.0.1:${port}/test/fixtures/mcp-compatibility.html`, {
      timeout: 60000,
    });
    await page
      .getByTestId("mcp-error-surface")
      .filter({ hasText: "IDE project is not open" })
      .waitFor();
    await page.getByText("调用耗时 78 毫秒", { exact: true }).waitFor();
    await page.getByRole("button", { name: "查看调用详情" }).click();
    await page.getByText("/fixture", { exact: false }).first().waitFor();
    await page.getByPlaceholder("10000").fill("12000");
    await page.getByPlaceholder("60000").fill("90000");
    const filters = page.getByPlaceholder("用逗号分隔工具名。允许名单填 [] 表示全部关闭。");
    await filters.nth(0).fill("list_directory_tree, build_project");
    await filters.nth(1).fill("build_project");
    await page.getByPlaceholder("my-mcp-server").fill("idea");
    await page.getByPlaceholder("npx", { exact: true }).fill("idea");
    for (const [label, option] of [
      ["服务器默认审批", "仅写操作询问"],
      ["启动要求", "必须就绪"],
      ["启动就绪方式", "可复用工具目录"],
      ["工具并发", "串行"],
    ]) {
      await page.getByRole("combobox", { name: label }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    }
    for (const [tool, decision] of [
      ["list_directory_tree", "允许"],
      ["build_project", "询问"],
      ["edit_file", "拒绝"],
    ]) {
      await page.getByRole("combobox", { name: tool + " 的审批" }).click();
      await page.getByRole("option", { name: decision, exact: true }).click();
    }
    await page.getByRole("button", { name: "保存", exact: true }).click();
    const output = page.getByTestId("mcp-saved");
    await output.filter({ hasText: "12000" }).waitFor();
    const config = JSON.parse(await output.textContent());
    assert.equal(config.startupTimeoutMs, 12000);
    assert.equal(config.timeoutMs, 90000);
    assert.equal(config.defaultToolsApprovalMode, "writes");
    assert.equal(config.required, true);
    assert.equal(config.startupReadiness, "catalog");
    assert.equal(config.supportsParallelToolCalls, false);
    assert.deepEqual(config.enabledTools, ["list_directory_tree", "build_project"]);
    assert.deepEqual(config.disabledTools, ["build_project"]);
    assert.deepEqual(config.toolApprovals, {
      list_directory_tree: "allow",
      build_project: "ask",
      edit_file: "deny",
    });
    await page.getByRole("combobox", { name: "类型", exact: true }).click();
    await page.getByRole("option", { name: "Streamable HTTP" }).click();
    await page.getByPlaceholder("https://mcp.example.com/mcp").fill("https://fixture.test/mcp");
    await page.getByLabel("Bearer Token 环境变量").fill("invalid token");
    const save = page.getByRole("button", { name: "保存", exact: true });
    assert.equal(await save.isDisabled(), true);
    await page.getByLabel("Bearer Token 环境变量").fill("MCP_TOKEN");
    await page.getByLabel("HTTP 请求头环境变量（JSON）").fill('{"X-Tenant":"MCP_TENANT"}');
    await save.click();
    await output.filter({ hasText: "MCP_TOKEN" }).waitFor();
    const http = JSON.parse(await output.textContent());
    assert.equal(http.bearerTokenEnvVar, "MCP_TOKEN");
    assert.deepEqual(http.envHttpHeaders, { "X-Tenant": "MCP_TENANT" });
  },
);
