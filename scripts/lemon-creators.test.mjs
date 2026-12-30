import assert from "node:assert/strict";
import { access, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { build } from "esbuild";
import { resolveLCodePlugins } from "../apps/lcode-cli/packages/bootstrap/src/plugins.ts";
import { createNodeSkillAdapter } from "../apps/lcode-cli/packages/adapters/src/skills/index.ts";
import { createNodeCustomCommandAdapter } from "../apps/lcode-cli/packages/adapters/src/commands/index.ts";
import { isRetiredZCodePluginId } from "../packages/shared/src/domains/extensions/plugin-identity.ts";
import { OFFICIAL_PLUGIN_DEFINITIONS } from "../apps/lcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts";
import { collectSeaOfficialPluginAssets } from "../apps/lcode-cli/packages/cli/scripts/sea-official-plugin-assets.mjs";
import { REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS } from "../packages/server/src/remote/lcodeAgentOfficialPluginAssets.ts";
import { stageAgentBundle } from "../packages/desktop/scripts/stage-agent-bundle.mjs";
import {
  copyAgentProvenanceInputs,
  stampFixtureAgentBundle,
} from "./agent-build-provenance.fixture.mjs";
import { loadPluginAgentProfiles } from "../apps/lcode-cli/packages/bootstrap/src/subagents.ts";

const repo = resolve(import.meta.dirname, "..");
const script = (creator, name) =>
  import(
    pathToFileURL(
      join(repo, `apps/lcode-cli/plugins/${creator}-plugin/skills/${creator}/scripts/${name}.mjs`),
    ).href
  );
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "lemon-creators-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const sourceJson = async (path) => JSON.parse(await readFile(path, "utf8"));

test("两个 Lemon 创建器默认可用，命令与技能关联，显式关闭与退役/第三方隔离", async (t) => {
  const root = await fixture(t);
  const config = join(root, "config.json");
  const options = {
    workingDirectory: root,
    pluginStorageRoot: join(root, "plugins"),
    userConfigPath: config,
    env: {},
  };
  const outcome = resolveLCodePlugins(options);
  for (const name of ["plugin-creator", "skill-creator"]) {
    const id = `${name}@lcode-plugins-official`;
    const metadata = outcome.plugins.find((p) => p.id === id);
    assert.ok(metadata);
    assert.equal(metadata.author, "Lemon");
    assert.equal(metadata.version, name === "skill-creator" ? "0.2.1" : "0.1.0");
    assert.equal(metadata.enabled, true);
    const manifest = await sourceJson(join(metadata.rootPath, ".lcode-plugin/plugin.json"));
    assert.equal(manifest.author.name, "Lemon");
    assert.equal(isRetiredZCodePluginId(`${name}@zcode-plugins-official`), true);
    assert.equal(isRetiredZCodePluginId(`${name}@personal`), false);
    const command = await createNodeCustomCommandAdapter().loadCommand({
      roots: outcome.commandRoots,
      workingDirectory: root,
      name: name === "plugin-creator" ? "create-plugin" : "create-skill",
    });
    assert.deepEqual(command.metadata.skills, [`${name}:${name}`]);
  }
  await writeFile(
    config,
    JSON.stringify({
      plugins: {
        enabledPlugins: {
          "plugin-creator@lcode-plugins-official": false,
          "skill-creator@lcode-plugins-official": false,
        },
      },
    }),
  );
  const disabled = resolveLCodePlugins(options);
  assert.equal(
    disabled.plugins
      .filter((p) => ["plugin-creator", "skill-creator"].includes(p.name))
      .every((p) => !p.enabled),
    true,
  );
});

test("插件脚手架使用 LCode 资源并拒绝覆盖、路径穿越与未知组件", async (t) => {
  const root = await fixture(t);
  const { createPlugin } = await script("plugin-creator", "create-basic-plugin");
  const { preflightPlugin } = await script("plugin-creator", "validate-plugin");
  const plugin = await createPlugin({
    name: "my-tool",
    parentPath: root,
    description: "Review local fixture changes",
    components: ["skills", "commands", "agents", "mcp", "hooks"],
  });
  assert.equal((await sourceJson(join(plugin, ".lcode-plugin/plugin.json"))).author.name, "Lemon");
  const before = await readFile(join(plugin, ".lcode-plugin/plugin.json"), "utf8");
  assert.deepEqual(await preflightPlugin(plugin), []);
  const mcp = await sourceJson(join(plugin, ".mcp.json"));
  assert.ok(mcp.mcpServers["my-tool"].args[0].includes("${LCODE_PLUGIN_ROOT}"));
  const hooks = await sourceJson(join(plugin, "hooks/hooks.json"));
  assert.equal(hooks.hooks.SessionStart[0].hooks[0].enabled, false);
  const userConfigPath = join(root, "config.json");
  await writeFile(userConfigPath, JSON.stringify({ plugins: { dirs: [plugin] } }));
  const discovered = resolveLCodePlugins({
    workingDirectory: root,
    userConfigPath,
    pluginStorageRoot: join(root, "inventory"),
    env: {},
  });
  const profiles = loadPluginAgentProfiles({ plugins: discovered.plugins });
  assert.ok(profiles.profiles.length > 0);
  assert.deepEqual(profiles.diagnostics, []);
  await assert.rejects(createPlugin({ name: "my-tool", parentPath: root, description: "new" }));
  assert.equal(await readFile(join(plugin, ".lcode-plugin/plugin.json"), "utf8"), before);
  await assert.rejects(createPlugin({ name: "../outside", parentPath: root, description: "bad" }));
  await assert.rejects(
    createPlugin({ name: "other", parentPath: root, description: "bad", components: ["unknown"] }),
  );
});

test("两个创建器的 links、SEA、Remote 和共享 staging 完整，缺脚本拒绝发布", async (t) => {
  const root = await fixture(t);
  const definitions = OFFICIAL_PLUGIN_DEFINITIONS.filter((d) =>
    ["plugin-creator", "skill-creator"].includes(d.name),
  );
  const assets = await collectSeaOfficialPluginAssets({
    root: join(repo, "apps/lcode-cli"),
    stagingDirectory: join(root, "sea"),
    requireRuntime: true,
  });
  for (const definition of definitions) {
    const plugin = assets.manifest.plugins.find((p) => p.name === definition.name);
    assert.equal(plugin.version, definition.version);
    for (const file of definition.requiredSeedPaths) {
      assert.ok(plugin.files.some((f) => f.path === file));
      assert.ok(
        REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS.includes(
          definition.name + "-plugin/" + file,
        ),
      );
      if (file.endsWith(".md")) {
        const source = join(repo, "apps/lcode-cli/plugins", definition.name + "-plugin", file);
        for (const [, link] of (await readFile(source, "utf8")).matchAll(/\]\(([^)]+)\)/gu)) {
          if (!/^(?:https?:|#)/u.test(link)) await access(resolve(dirname(source), link));
        }
      }
    }
  }
  await copyAgentProvenanceInputs(root);
  const bundle = join(root, "apps/lcode-cli/packages/cli/dist/lcode.cjs");
  await mkdir(dirname(bundle), { recursive: true });
  await writeFile(bundle, "// isolated fixture\n");
  await stampFixtureAgentBundle(root, bundle);
  for (const name of [
    "lemon-workflow",
    "lemon-video-studio",
    "lcode-cua",
    "lcode-guide",
    "plugin-creator",
    "skill-creator",
  ]) {
    await cp(
      join(repo, "apps/lcode-cli/plugins", name + "-plugin"),
      join(root, "apps/lcode-cli/plugins", name + "-plugin"),
      { recursive: true },
    );
  }
  const stage = () =>
    stageAgentBundle({
      repoRoot: root,
      platformKey: "win32-x64",
      koffiPackageRoot: join(repo, "apps/lcode-cli/packages/adapters"),
      log: () => {},
    });
  await stage();
  for (const definition of definitions)
    for (const file of definition.requiredSeedPaths) {
      assert.deepEqual(
        await readFile(
          join(
            root,
            "packages/desktop/bundled-agents/win32-x64/glm/packages",
            definition.name + "-plugin",
            file,
          ),
        ),
        await readFile(join(repo, "apps/lcode-cli/plugins", definition.name + "-plugin", file)),
      );
    }
  const missing = join(
    root,
    "apps/lcode-cli/plugins/skill-creator-plugin/skills/skill-creator/scripts/validate-skill.mjs",
  );
  await rm(missing);
  await assert.rejects(stage(), (error) => error.message.includes(missing));
});

test("创建器仅按 lcode-plugins-official 身份匹配本地图标，退役和第三方同名不误匹配", async (t) => {
  const root = await fixture(t);
  const outfile = join(root, "icon.cjs");
  await build({
    entryPoints: [
      join(repo, "packages/ui/src/features/settings/plugins-mcp/model/pluginIconSource.ts"),
    ],
    tsconfig: join(repo, "packages/ui/tsconfig.json"),
    bundle: true,
    platform: "node",
    format: "cjs",
    loader: { ".png": "dataurl", ".svg": "dataurl" },
    outfile,
  });
  const { resolvePluginIconSource } = createRequire(import.meta.url)(outfile);
  const current = resolvePluginIconSource("plugin-creator@lcode-plugins-official");
  assert.ok(current);
  assert.equal(resolvePluginIconSource("plugin-creator@zcode-plugins-official"), undefined);
  assert.equal(resolvePluginIconSource("plugin-creator@personal"), undefined);
});

test("开发 catalog 幂等更新且保留身份、元数据、其他条目；异源与锁冲突不写入", async (t) => {
  const root = await fixture(t);
  const { createPlugin } = await script("plugin-creator", "create-basic-plugin");
  const { upsertDevMarketplace } = await script("plugin-creator", "upsert-dev-marketplace");
  const plugin = await createPlugin({
    name: "local-tool",
    parentPath: root,
    description: "Inspect fixture files",
    components: ["skills"],
  });
  const initial = await upsertDevMarketplace({ pluginPath: plugin, nameZh: "本地工具" });
  assert.ok(initial.marketplaceId.startsWith("dev-"));
  assert.equal((await upsertDevMarketplace({ pluginPath: plugin })).changed, false);
  const catalog = await sourceJson(initial.marketplacePath);
  catalog.custom = { retained: true };
  catalog.plugins.push({ name: "other-tool", source: "./other-tool", displayName: "Keep me" });
  catalog.plugins[0].tags = ["retained"];
  await writeFile(initial.marketplacePath, JSON.stringify(catalog));
  const manifestPath = join(plugin, ".lcode-plugin/plugin.json");
  const manifest = await sourceJson(manifestPath);
  manifest.version = "0.1.1";
  await writeFile(manifestPath, JSON.stringify(manifest));
  const updated = await upsertDevMarketplace({ pluginPath: plugin });
  assert.equal(updated.pluginId, initial.pluginId);
  const current = await sourceJson(initial.marketplacePath);
  assert.deepEqual(current.custom, catalog.custom);
  assert.deepEqual(current.plugins[1], catalog.plugins[1]);
  assert.deepEqual(current.plugins[0].tags, ["retained"]);
  assert.equal(current.plugins[0].version, "0.1.1");
  assert.equal(current.plugins[0].displayName_i18n["zh-CN"], "本地工具");
  await writeFile(initial.marketplacePath + ".lock", "owned-fixture-lock");
  const snapshot = await readFile(initial.marketplacePath, "utf8");
  await assert.rejects(upsertDevMarketplace({ pluginPath: plugin }), /busy|锁/iu);
  assert.equal(await readFile(initial.marketplacePath, "utf8"), snapshot);
  await rm(initial.marketplacePath + ".lock");
  current.plugins[0].source = "./another-source";
  await writeFile(initial.marketplacePath, JSON.stringify(current));
  await assert.rejects(upsertDevMarketplace({ pluginPath: plugin }), /conflict|冲突/iu);
});

test("插件预检识别缺文件与链接越界；目录名不被误用为插件身份", async (t) => {
  const root = await fixture(t);
  const { createPlugin } = await script("plugin-creator", "create-basic-plugin");
  const { preflightPlugin } = await script("plugin-creator", "validate-plugin");
  const { upsertDevMarketplace } = await script("plugin-creator", "upsert-dev-marketplace");
  const plugin = await createPlugin({
    name: "directory",
    parentPath: root,
    description: "Fixture source",
    components: ["skills"],
  });
  const manifestPath = join(plugin, ".lcode-plugin/plugin.json");
  const manifest = await sourceJson(manifestPath);
  manifest.name = "actual.tool";
  await writeFile(manifestPath, JSON.stringify(manifest));
  assert.equal(
    (await upsertDevMarketplace({ pluginPath: plugin })).pluginId.startsWith("actual.tool@"),
    true,
  );
  manifest.commands = "../outside";
  await writeFile(manifestPath, JSON.stringify(manifest));
  assert.ok((await preflightPlugin(plugin)).length > 0);
  const outside = join(root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "private.txt"), "retained");
  await symlink(outside, join(plugin, "linked"), "junction");
  manifest.commands = "./linked";
  await writeFile(manifestPath, JSON.stringify(manifest));
  assert.ok((await preflightPlugin(plugin)).length > 0);
  assert.equal(await readFile(join(outside, "private.txt"), "utf8"), "retained");
});

test("创建器设置的初始模式可被 LCode 读取，错误值不创建目录", async (t) => {
  const root = await fixture(t);
  const parentPath = join(root, ".lcode/skills");
  const { initSkill } = await script("skill-creator", "init-skill");
  const adapter = createNodeSkillAdapter({ homeDirectory: join(root, "empty-home") });
  for (const mode of ["auto", "on-demand", "manual"]) {
    const name = "skill-" + mode;
    await initSkill({ name, parentPath, mode, description: "Test the selected mode." });
    const { metadata } = await adapter.loadSkill({ name, workingDirectory: root });
    assert.equal(metadata.policy?.allowImplicitInvocation !== false, mode === "auto", mode);
    assert.equal(!!metadata.policy?.onDemand, mode === "on-demand", mode);
  }
  const invalid = {
    parentPath,
    mode: "disabled",
    name: "unsupported-mode",
    description: "Invalid setting",
  };
  await assert.rejects(initSkill(invalid), /mode/);
  await assert.rejects(access(join(parentPath, invalid.name)), { code: "ENOENT" });
});

test("技能初始化可被真实 LCode loader 发现，修改验证与引用问题有证据", async (t) => {
  const root = await fixture(t);
  const { initSkill } = await script("skill-creator", "init-skill");
  const { validateSkill } = await script("skill-creator", "validate-skill");
  const skill = await initSkill({
    name: "project-review",
    parentPath: join(root, ".lcode/skills"),
    description: "审查本项目变更并报告实际验证结果。",
    body: "读取项目规则，确认比较范围，审查变更并报告结果。",
    resources: ["references"],
  });
  assert.equal((await validateSkill(skill)).valid, true);
  const adapter = createNodeSkillAdapter({ homeDirectory: join(root, "empty-home") });
  const loaded = await adapter.loadSkill({ name: "project-review", workingDirectory: root });
  assert.equal(loaded.metadata.description, "审查本项目变更并报告实际验证结果。");
  await assert.rejects(
    initSkill({
      name: "project-review",
      parentPath: join(root, ".lcode/skills"),
      description: "duplicate",
    }),
  );
  const path = join(skill, "SKILL.md");
  await writeFile(
    path,
    "---\nname: project-review\ndescription: >-\n  Review project changes\n  and report actual checks.\n---\n\nRead [missing reference](references/missing.md).\n",
  );
  const report = await validateSkill(skill);
  assert.equal(report.valid, false);
  assert.ok(report.errors.length > 0);
  await writeFile(join(skill, "references/missing.md"), "# Actual reference\n");
  assert.equal((await validateSkill(skill)).valid, true);
  assert.equal(
    (await adapter.loadSkill({ name: "project-review", workingDirectory: root })).metadata
      .description,
    "Review project changes and report actual checks.",
  );
});

test("评估格式校验区分正负触发用例，不伪造模型评估结果", async (t) => {
  const root = await fixture(t);
  const { validateEvals } = await script("skill-creator", "validate-evals");
  const path = join(root, "evals.json");
  const values = {
    skillName: "project-review",
    cases: [
      {
        id: "review",
        prompt: "审查当前仓库的修改",
        shouldTrigger: true,
        expected: "确认比较基准并给出检查证据",
      },
      {
        id: "translate",
        prompt: "翻译这句话",
        shouldTrigger: false,
        expected: "直接翻译，不加载项目审查流程",
      },
    ],
  };
  await writeFile(path, JSON.stringify(values));
  const valid = await validateEvals(path);
  assert.equal(valid.valid, true);
  assert.equal(valid.modelEvaluated, false);
  values.cases.push({ ...values.cases[0] });
  await writeFile(path, JSON.stringify(values));
  assert.equal((await validateEvals(path)).valid, false);
});
