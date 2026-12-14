import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LCODE_AGENT_PROVIDER } from "@lcode/shared";
import { SPECIALIST_ROLE_PRESETS } from "@lcode/shared/specialist-role-presets";
import { parseCodexAgentToml } from "./codexAgentImport.js";
import { createSubagentsService } from "./subagentsService.js";

test("parseCodexAgentToml parses multiline TOML instructions, arrays, and validates names", () => {
  const toml = [
    "# comment",
    'tags = [\n  "analysis",\n  "spec",\n]',
    'name = "product_manager"',
    'description = "产品经理，梳理用户目标和验收标准。"',
    'developer_instructions = """',
    "提取目标并给出验收标准。",
    "默认只读分析。",
    '"""',
  ].join("\n");

  const parsed = parseCodexAgentToml(toml, "/tmp/product_manager.toml");
  assert.equal(parsed.diagnostic, undefined);
  assert.equal(parsed.agent?.name, "product_manager");
  assert.equal(parsed.agent?.description, "产品经理，梳理用户目标和验收标准。");
  assert.match(parsed.agent?.developerInstructions ?? "", /提取目标并给出验收标准/u);

  const malformed = parseCodexAgentToml('name = "unterminated\n', "/tmp/broken.toml");
  assert.equal(malformed.diagnostic?.code, "codex_agent_invalid_toml");

  const reserved = parseCodexAgentToml(
    'name = "Explore"\ndescription = "x"\ndeveloper_instructions = "y"\n',
    "/tmp/explore.toml",
  );
  assert.equal(reserved.diagnostic?.code, "codex_agent_reserved_name");

  const invalid = parseCodexAgentToml(
    'name = "bad name!"\ndescription = "x"\ndeveloper_instructions = "y"\n',
    "/tmp/bad.toml",
  );
  assert.equal(invalid.diagnostic?.code, "codex_agent_invalid_name");
});

test("SubagentsService supports autoRoleDelegation, role presets, underscore names, and Codex import", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-role-team-"));
  const homeDir = join(root, "home");
  const codexHomeDir = join(root, "codex");
  const workspacePath = join(root, "workspace");

  try {
    await mkdir(join(codexHomeDir, "agents"), { recursive: true });
    await mkdir(workspacePath, { recursive: true });

    await writeFile(
      join(codexHomeDir, "agents", "reviewer.toml"),
      [
        'name = "reviewer"',
        'description = "代码审查专家"',
        'developer_instructions = """',
        "只读审查，仅报告有证据的问题。",
        '"""',
      ].join("\n"),
      "utf-8",
    );
    await writeFile(
      join(codexHomeDir, "agents", "ui_designer.toml"),
      [
        'name = "ui_designer"',
        'description = "UI/UX 设计师"',
        'developer_instructions = """',
        "检查布局、焦点与对比度。",
        '"""',
      ].join("\n"),
      "utf-8",
    );

    const service = createSubagentsService({
      homeDir,
      codexHomeDir,
      isDesktopRuntime: true,
    });

    // 1. 开箱即内置 10 个增强版专业角色 + 默认自动分工为 true，且支持单独启停与模型覆写
    const initial = await service.list({ workspacePath, provider: LCODE_AGENT_PROVIDER });
    assert.equal(initial.autoRoleDelegation, true);
    assert.equal(initial.agents.length, 2 + SPECIALIST_ROLE_PRESETS.length);
    const builtInReviewer = initial.agents.find((agent) => agent.name === "reviewer");
    assert.ok(builtInReviewer);
    assert.equal(builtInReviewer.source, "built-in");
    assert.equal(builtInReviewer.enabled, true);
    assert.deepEqual(builtInReviewer.disallowedTools, ["Edit", "Write", "NotebookEdit"]);

    await service.setEnabled({ agentId: builtInReviewer.id, enabled: false });
    const afterDisableBuiltIn = await service.list({
      workspacePath,
      provider: LCODE_AGENT_PROVIDER,
    });
    assert.equal(
      afterDisableBuiltIn.agents.find((agent) => agent.name === "reviewer")?.enabled,
      false,
    );
    await service.setEnabled({ agentId: builtInReviewer.id, enabled: true });

    await service.setBuiltInModelOverride({
      agentName: "architect",
      modelSelection: { providerId: "openai", modelId: "gpt-5.4" },
    });
    const afterModelOverride = await service.list({
      workspacePath,
      provider: LCODE_AGENT_PROVIDER,
    });
    assert.equal(
      afterModelOverride.agents.find((agent) => agent.name === "architect")?.modelSelection
        ?.modelId,
      "gpt-5.4",
    );

    await service.setAutoRoleDelegation({ enabled: false });
    const disabled = await service.list({ workspacePath, provider: LCODE_AGENT_PROVIDER });
    assert.equal(disabled.autoRoleDelegation, false);

    await service.setAutoRoleDelegation({ enabled: true });

    // 2. 探测并导入 Codex TOML 角色（覆盖同名内置角色，settingsUserOnly 不重复展示）
    const detected = await service.detectCodexAgents();
    assert.equal(detected.found, true);
    assert.deepEqual(
      detected.agents.map((item) => item.name),
      ["reviewer", "ui_designer"],
    );

    const imported = await service.importCodexAgents();
    assert.deepEqual(imported.imported.sort(), ["reviewer", "ui_designer"]);
    assert.deepEqual(imported.failed, []);

    const settingsOnly = await service.list({
      workspacePath: "",
      provider: LCODE_AGENT_PROVIDER,
      mode: "settingsUserOnly",
    });
    assert.equal(settingsOnly.agents.filter((agent) => agent.name === "reviewer").length, 1);
    assert.equal(settingsOnly.agents.find((agent) => agent.name === "reviewer")?.source, "user");

    // 重复导入默认跳过不覆盖
    const secondImport = await service.importCodexAgents();
    assert.deepEqual(secondImport.imported, []);
    assert.deepEqual(secondImport.skipped.sort(), ["reviewer", "ui_designer"]);

    // 3. 安装全部 10 个专业角色预设：已导入的 2 个跳过，安装其余 8 个
    const presetResult = await service.installRolePresets();
    assert.equal(presetResult.installed.length, SPECIALIST_ROLE_PRESETS.length - 2);
    assert.deepEqual(presetResult.skipped.sort(), ["reviewer", "ui_designer"]);
    assert.deepEqual(presetResult.failed, []);

    const listed = await service.list({ workspacePath, provider: LCODE_AGENT_PROVIDER });
    const reviewer = listed.agents.find((agent) => agent.name === "reviewer");
    const frontend = listed.agents.find((agent) => agent.name === "frontend");
    const pm = listed.agents.find((agent) => agent.name === "product_manager");
    assert.ok(reviewer);
    assert.ok(frontend);
    assert.ok(pm);
    assert.equal(reviewer.modelSelection, undefined);
    assert.deepEqual(reviewer.disallowedTools, ["Edit", "Write", "NotebookEdit"]);
    assert.equal(frontend.disallowedTools, undefined);

    // 4. 下划线名称支持手动新建与删除
    const created = await service.createAgent({
      provider: LCODE_AGENT_PROVIDER,
      scope: "workspace",
      workspacePath,
      config: {
        name: "perf_specialist",
        description: "性能优化专家",
        systemPrompt: "先建基准再优化。",
      },
    });
    assert.equal(created.agent.name, "perf_specialist");
    await service.deleteAgent({ agentId: created.agent.id, filePath: created.agent.path });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
