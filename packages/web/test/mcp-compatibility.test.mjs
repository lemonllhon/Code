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
    await page
      .getByText("browser screenshot surface preparation timed out after 3000ms", { exact: true })
      .waitFor();
    await page.getByRole("button", { name: "编辑 idea", exact: true }).click();
    assert.equal(
      await page.getByRole("textbox", { name: "参数 1", exact: true }).inputValue(),
      "C:/Program Files/IDE",
    );
    await page.getByRole("button", { name: "添加参数" }).click();
    await page.getByRole("textbox", { name: "参数 2", exact: true }).fill("--old");
    await page.getByRole("button", { name: "添加参数" }).click();
    await page.getByRole("textbox", { name: "参数 3", exact: true }).fill("--with spaces");
    await page.getByRole("button", { name: "删除参数 2" }).click();
    await page.getByRole("button", { name: "添加环境变量" }).click();
    await page.getByLabel("环境变量 2 名称").fill("EMPTY");
    assert.equal(await page.getByRole("button", { name: "保存", exact: true }).isDisabled(), true);
    await page.getByLabel("环境变量 2 名称").fill("TOKEN");
    await page.getByLabel("环境变量 2 值").fill("fixture token");
    await page.getByRole("button", { name: "添加环境变量" }).click();
    await page.getByRole("button", { name: "删除环境变量 3" }).click();
    await page.getByRole("button", { name: "Switch editor" }).click();
    await page.getByRole("button", { name: "Switch editor" }).click();
    await page.getByRole("textbox", { name: "参数 2", exact: true }).waitFor();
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
    await page
      .getByText("服务器默认审批作用于常规权限模式；开启「完全访问」时会自动放行。", {
        exact: true,
      })
      .waitFor();
    await page
      .getByText(
        "逐工具规则优先于服务器默认审批；显式设为「询问」或「拒绝」的工具在「完全访问」下仍生效。",
        { exact: true },
      )
      .waitFor();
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
    assert.deepEqual(config.args, ["C:/Program Files/IDE", "--with spaces"]);
    assert.deepEqual(config.env, { EMPTY: "", TOKEN: "fixture token" });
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
    await page.getByRole("button", { name: "编辑 fixture", exact: true }).click();
    await page.locator('[data-config-key="mode"]').fill("changed");
    await page.getByRole("button", { name: "保存配置" }).click();
    const pluginOutput = page.getByTestId("plugin-mcp-saved");
    await pluginOutput.filter({ hasText: "changed" }).waitFor();
    assert.deepEqual(JSON.parse(await pluginOutput.textContent()), {
      options: { mode: "changed" },
      clearOptionKeys: [],
    });
    await page.getByRole("button", { name: "编辑 node_repl", exact: true }).click();
    await page.getByText("该服务器由内置宿主管理。").waitFor();
    assert.equal(await page.getByRole("button", { name: "保存配置" }).count(), 0);
    const request = page.getByTestId("screenshot-prepare-request");
    await page.getByRole("button", { name: "Prepare screenshot" }).click();
    await page.getByRole("button", { name: "Show foreign tab" }).click();
    assert.equal(await request.textContent(), "none");
    await page.getByRole("button", { name: "Show owner tab" }).click();
    assert.equal(await request.textContent(), "prepare-fixture");
    await page.getByRole("button", { name: "Release screenshot" }).click();
    assert.equal(await request.textContent(), "none");
    await page.getByRole("button", { name: "Show foreign tab" }).click();
    await page.getByRole("button", { name: "Prepare screenshot" }).click();
    await page.getByRole("button", { name: "Release screenshot" }).click();
    await page.getByRole("button", { name: "Show owner tab" }).click();
    assert.equal(await request.textContent(), "none");
  },
);
