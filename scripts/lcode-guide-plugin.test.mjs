import assert from "node:assert/strict";
import { access, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { createNodeCustomCommandAdapter } from "../apps/lcode-cli/packages/adapters/src/commands/index.ts";
import { createNodeSkillAdapter } from "../apps/lcode-cli/packages/adapters/src/skills/index.ts";
import { createConfig } from "../apps/lcode-cli/packages/adapters/src/config/config-factory.ts";
import { LCodeConfigFileSchema } from "../apps/lcode-cli/packages/adapters/src/config/schema.ts";
import { expandCustomCommandPrompt } from "../apps/lcode-cli/packages/contracts/src/index.ts";
import {
  resolveLCodePlugins,
  setLCodePluginEnabled,
} from "../apps/lcode-cli/packages/bootstrap/src/plugins.ts";
import {
  OFFICIAL_PLUGIN_DEFINITIONS,
  DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
} from "../apps/lcode-cli/packages/bootstrap/src/app/official-plugin-definitions.ts";
import { DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS as settingsDefaults } from "../packages/shared/src/domains/extensions/plugin-marketplaces.ts";
import {
  isRetiredZCodePluginId,
  stripRetiredZCodePluginConfigRecord,
} from "../packages/shared/src/domains/extensions/plugin-identity.ts";
import { collectSeaOfficialPluginAssets } from "../apps/lcode-cli/packages/cli/scripts/sea-official-plugin-assets.mjs";
import { REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS } from "../packages/server/src/remote/lcodeAgentOfficialPluginAssets.ts";
import { resolveLCodeCustomCommandPrompt } from "../apps/lcode-cli/packages/bootstrap/src/custom-command-prompt.ts";
import { stageAgentBundle } from "../packages/desktop/scripts/stage-agent-bundle.mjs";
import {
  copyAgentProvenanceInputs,
  stampFixtureAgentBundle,
} from "./agent-build-provenance.fixture.mjs";

const current = "lcode-guide@lcode-plugins-official";
const previous = "zcode-guide@zcode-plugins-official";
const packageRoot = resolve(import.meta.dirname, "../apps/lcode-cli/plugins/lcode-guide-plugin");
const requiredSkills = [
  "lcode-configuration-guide",
  ...["mcp", "commands", "skills", "hooks", "plugins"].map((name) => `diagnosing-lcode-${name}`),
];

async function fixture(t, plugins = {}) {
  const root = await mkdtemp(join(tmpdir(), "lcode-guide-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = {
    workingDirectory: root,
    userConfigPath: join(root, "config.json"),
    pluginStorageRoot: join(root, "plugins"),
    env: {},
  };
  await writeFile(
    options.userConfigPath,
    JSON.stringify({ plugins, storage: { dir: join(root, "profile") } }),
  );
  return { root, options };
}

test("Lemon guide 真实 seed、命令展开和六个技能完整可用", async (t) => {
  const { root, options } = await fixture(t);
  const outcome = resolveLCodePlugins(options);
  const guide = outcome.plugins.find((p) => p.id === current);
  assert.ok(guide);
  assert.equal(guide.author, "Lemon");
  assert.equal(guide.version, "0.1.0");
  assert.equal(guide.enabled, true);
  assert.deepEqual([...DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS].sort(), [...settingsDefaults].sort());
  assert.equal(
    guide.rootPath,
    join(options.pluginStorageRoot, "cache/lcode-plugins-official/lcode-guide/0.1.0"),
  );
  const commands = createNodeCustomCommandAdapter({ includeLcodeCommands: false });
  const command = await commands.loadCommand({
    name: "guide",
    roots: outcome.commandRoots,
    workingDirectory: root,
  });
  assert.deepEqual(command.metadata.skills, ["lcode-guide:lcode-configuration-guide"]);
  const prompt = expandCustomCommandPrompt({ command, args: "排查当前项目的 MCP 连接" }).prompt;
  assert.ok(prompt.includes("排查当前项目的 MCP 连接"));
  const actualPrompt = await resolveLCodeCustomCommandPrompt(
    "/guide 排查当前项目的 MCP 连接",
    options,
  );
  assert.ok(actualPrompt.includes("排查当前项目的 MCP 连接"));
  const skills = createNodeSkillAdapter({ includeLcodeSkills: false });
  const found = await skills.discoverSkills({ workingDirectory: root, roots: outcome.skillRoots });
  assert.deepEqual(
    found.skills
      .filter((s) => s.pluginName === "lcode-guide")
      .map((s) => s.name)
      .sort(),
    [...requiredSkills].sort(),
  );
  for (const name of requiredSkills) {
    const content = await skills.loadSkill({
      name: `lcode-guide:${name}`,
      workingDirectory: root,
      roots: outcome.skillRoots,
    });
    assert.ok(content.content.length > 100);
  }
  await setLCodePluginEnabled({ ...options, plugin: current, enabled: false });
  const disabled = resolveLCodePlugins(options);
  assert.equal(
    disabled.commandRoots.some((r) => r.path.startsWith(guide.rootPath)),
    false,
  );
  assert.equal(
    disabled.skillRoots.some((r) => r.path.startsWith(guide.rootPath)),
    false,
  );
});

test("Desktop 共享 staging 包含真实 Guide 内容，缺失 reference 时拒绝发布", async (t) => {
  const { root } = await fixture(t);
  const repo = resolve(import.meta.dirname, "..");
  await copyAgentProvenanceInputs(root);
  const bundle = join(root, "apps/lcode-cli/packages/cli/dist/lcode.cjs");
  await mkdir(dirname(bundle), { recursive: true });
  await writeFile(bundle, "// isolated fixture bundle\n");
  await stampFixtureAgentBundle(root, bundle);
  for (const name of [
    "lcode-guide-plugin",
    "lemon-workflow-plugin",
    "lemon-video-studio-plugin",
    "lcode-cua-plugin",
    "plugin-creator-plugin",
    "skill-creator-plugin",
  ]) {
    await cp(
      join(repo, "apps/lcode-cli/plugins", name),
      join(root, "apps/lcode-cli/plugins", name),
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
  const definition = OFFICIAL_PLUGIN_DEFINITIONS.find((d) => d.name === "lcode-guide");
  for (const path of definition.requiredSeedPaths) {
    assert.deepEqual(
      await readFile(
        join(
          root,
          "packages/desktop/bundled-agents/win32-x64/glm/packages/lcode-guide-plugin",
          path,
        ),
      ),
      await readFile(join(packageRoot, path)),
    );
  }
  const missing = join(
    root,
    "apps/lcode-cli/plugins/lcode-guide-plugin/skills/lcode-configuration-guide/references/hooks.md",
  );
  await rm(missing);
  await assert.rejects(stage(), (error) => error.message.includes(missing));
});

test("lcode-guide 使用唯一 lcode-plugins-official 身份，自动剔除历史 zcode 键且第三方独立", async (t) => {
  const { options } = await fixture(t, {
    enabledPlugins: { [previous]: false, [current]: false },
    options: { [previous]: { obsolete: true }, [current]: { retained: "fixture" } },
  });
  assert.equal(isRetiredZCodePluginId(previous), true);
  assert.equal(isRetiredZCodePluginId("lcode-guide@zcode-plugins-official"), true);
  assert.equal(isRetiredZCodePluginId("zcode-guide@personal"), false);
  assert.deepEqual(
    stripRetiredZCodePluginConfigRecord({
      [previous]: true,
      [current]: false,
      "zcode-guide@personal": true,
    }),
    {
      [current]: false,
      "zcode-guide@personal": true,
    },
  );
  const guide = resolveLCodePlugins(options).plugins.find((p) => p.id === current);
  assert.equal(guide.enabled, false);
  assert.equal(guide.configuredOptions.retained, "fixture");
  await writeFile(
    options.userConfigPath,
    JSON.stringify({ plugins: { enabledPlugins: { [current]: true } } }),
  );
  const projectConfigPath = join(options.workingDirectory, "project.json");
  await writeFile(
    projectConfigPath,
    JSON.stringify({ plugins: { enabledPlugins: { [current]: false } } }),
  );
  assert.equal(
    resolveLCodePlugins({ ...options, projectConfigPath }).plugins.find((p) => p.id === current)
      .enabled,
    false,
  );
});

test("当前命令同名优先和技能同名并存的指南规则可由真实 resolver 验证", async (t) => {
  const { root } = await fixture(t);
  const home = join(root, "home");
  const userCommand = join(home, ".lcode/commands/review.md");
  const projectCommand = join(root, ".lcode/commands/review.md");
  for (const [path, body] of [
    [userCommand, "user command"],
    [projectCommand, "project command"],
  ]) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `---\ndescription: Review a fixture\n---\n${body}\n`);
  }
  const commandPort = createNodeCustomCommandAdapter({ homeDirectory: home });
  const commands = await commandPort.discoverCommands({ workingDirectory: root });
  assert.equal(commands.commands.filter((c) => c.name === "review").length, 1);
  assert.equal(
    commands.diagnostics.some((d) => d.code === "custom_command_duplicate_name"),
    true,
  );
  assert.equal(
    (await commandPort.loadCommand({ name: "review", workingDirectory: root })).content,
    "user command",
  );
  const userSkill = join(home, ".lcode/skills/same/SKILL.md");
  const projectSkill = join(root, ".lcode/skills/same/SKILL.md");
  for (const [path, body] of [
    [userSkill, "user skill"],
    [projectSkill, "project skill"],
  ]) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      `---\nname: same\ndescription: Test the actual discovery order\n---\n${body}\n`,
    );
  }
  const skillPort = createNodeSkillAdapter({ homeDirectory: home });
  const skills = await skillPort.discoverSkills({ workingDirectory: root });
  assert.equal(skills.skills.filter((s) => s.name === "same").length, 2);
  assert.equal(
    (await skillPort.loadSkill({ name: "same", workingDirectory: root })).content,
    "user skill",
  );
});

test("指南配置示例通过实际 schema，MCP User 覆盖与项目 Hook 待信任规则可复现", async (t) => {
  const { root, options } = await fixture(t);
  const examples = join(packageRoot, "skills/lcode-configuration-guide/examples");
  for (const file of await readdir(examples)) {
    if (!file.endsWith(".json")) continue;
    const value = JSON.parse(await readFile(join(examples, file), "utf8"));
    assert.equal(LCodeConfigFileSchema.safeParse(value).success, true, file);
  }
  const user = JSON.parse(await readFile(join(examples, "mcp-stdio.json"), "utf8"));
  const project = JSON.parse(await readFile(join(examples, "hooks-process.json"), "utf8"));
  project.mcp = {
    servers: {
      "local-tools": { ...user.mcp.servers["local-tools"], args: ["project.mjs"] },
      "project-tools": { ...user.mcp.servers["local-tools"], args: ["./tools/project.mjs"] },
    },
  };
  await writeFile(options.userConfigPath, JSON.stringify(user));
  await mkdir(join(root, ".lcode"), { recursive: true });
  await writeFile(join(root, ".lcode/config.json"), JSON.stringify(project));
  const result = createConfig({ ...options });
  assert.deepEqual(
    result.config.mcp.servers["local-tools"].args,
    user.mcp.servers["local-tools"].args,
  );
  assert.equal(result.sources.mcp.serverSources["local-tools"], "user");
  assert.deepEqual(result.config.mcp.servers["local-tools"].toolApprovals, {
    list_files: "allow",
    build_project: "ask",
    delete_file: "deny",
  });
  assert.deepEqual(result.config.mcp.servers["project-tools"].toolApprovals, {
    build_project: "ask",
    delete_file: "deny",
  });
  assert.equal(result.config.mcp.servers["project-tools"].cwd, root);
  assert.equal(
    result.sources.project.diagnostics.some((d) => d.code === "config_project_hooks_pending_trust"),
    true,
  );
  assert.ok(result.sources.project.workspaceHookSnapshot);
  assert.equal(Object.keys(result.config.hooks.events).length, 0);
});

test("references/示例链接和 filesystem、SEA、Remote 必需发布资产一致", async (t) => {
  const { root } = await fixture(t);
  const definition = OFFICIAL_PLUGIN_DEFINITIONS.find((d) => d.name === "lcode-guide");
  assert.equal(definition.version, "0.1.0");
  const pending = [packageRoot];
  const documents = [];
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.name.endsWith(".md")) documents.push(path);
    }
  }
  for (const path of documents) {
    for (const [, link] of (await readFile(path, "utf8")).matchAll(/\]\(([^)]+)\)/gu)) {
      if (!/^(?:https?:|#)/u.test(link)) await access(resolve(dirname(path), link.split("#")[0]));
    }
  }
  const assets = await collectSeaOfficialPluginAssets({
    root: resolve(packageRoot, "../.."),
    stagingDirectory: join(root, "sea"),
    requireRuntime: true,
  });
  const guide = assets.manifest.plugins.find((p) => p.name === "lcode-guide");
  assert.ok(guide);
  for (const path of definition.requiredSeedPaths) {
    assert.equal(
      guide.files.some((f) => f.path === path),
      true,
      path,
    );
    assert.equal(
      REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS.includes(`lcode-guide-plugin/${path}`),
      true,
      path,
    );
  }
});
