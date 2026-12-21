import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createConfig } from "../apps/lcode-cli/packages/adapters/src/config/index.ts";
import { createAppSkillPort } from "../apps/lcode-cli/packages/bootstrap/src/app/app-skills.ts";

// 复现「驻留 agent 启动快照缺失插件技能根」：启动时 pluginOutcome.skillRoots 为空，
// 磁盘上插件已安装；loadSkill 必须自动重解析一次并成功，而不是直接抛 Skill not found。
async function createFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "lcode-skill-plugin-refresh-"));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const workspacePath = join(directory, "workspace");
  await mkdir(workspacePath, { recursive: true });
  const userConfigPath = join(directory, "config.json");
  // 市场安装插件默认不启用，启用态由 plugins.enabledPlugins 决定（与真实 config.json 形态一致）。
  await writeFile(
    userConfigPath,
    JSON.stringify({
      skills: { enabled: true },
      plugins: { enabledPlugins: { "demo-plugin@mk-test": true } },
    }),
  );

  const pluginStorageRoot = join(directory, "plugins");
  const installPath = join(pluginStorageRoot, "cache", "mk-test", "demo-plugin", "1.0.0");
  const skillDirectory = join(installPath, "skills", "demo-router");
  await mkdir(skillDirectory, { recursive: true });
  await mkdir(join(installPath, ".lcode-plugin"), { recursive: true });
  await writeFile(
    join(installPath, ".lcode-plugin", "plugin.json"),
    JSON.stringify({ name: "demo-plugin" }),
  );
  await writeFile(
    join(skillDirectory, "SKILL.md"),
    "---\nname: demo-router\ndescription: Demo router skill for refresh testing\n---\nBody\n",
  );
  await writeFile(
    join(pluginStorageRoot, "installed_plugins.json"),
    JSON.stringify(
      {
        version: 1,
        plugins: [
          {
            id: "demo-plugin@mk-test",
            name: "demo-plugin",
            marketplace: "mk-test",
            version: "1.0.0",
            installPath,
            installedAt: "2026-12-22T00:00:00.000Z",
            updatedAt: "2026-12-22T00:00:00.000Z",
            scope: "user",
            source: "./demo-plugin",
          },
        ],
      },
      null,
      2,
    ),
  );

  const configResult = createConfig({ workingDirectory: workspacePath, userConfigPath });
  const port = createAppSkillPort({
    options: { userConfigPath, skipUserConfig: false, pluginStorageRoot },
    configResult,
    pluginOutcome: { plugins: [], hooks: [], mcpServers: {}, skillRoots: [], diagnostics: [] },
    runtimeConfig: { workingDirectory: workspacePath },
  });
  assert.ok(port);
  return { directory, workspacePath, port };
}

test("loadSkill re-resolves plugin skill roots installed after agent startup", async (t) => {
  const { workspacePath, port } = await createFixture(t);

  const loaded = await port.loadSkill({ name: "demo-router", workingDirectory: workspacePath });
  assert.equal(loaded.metadata.name, "demo-router");
  assert.equal(loaded.metadata.pluginName, "demo-plugin");

  // 重解析后目录自愈：discoverSkills 能看到插件技能。
  const catalog = await port.discoverSkills({ workingDirectory: workspacePath });
  assert.ok(catalog.skills.some((skill) => skill.name === "demo-router"));
});

test("qualified plugin:skill name also triggers the refresh", async (t) => {
  const { workspacePath, port } = await createFixture(t);

  const loaded = await port.loadSkill({
    name: "demo-plugin:demo-router",
    workingDirectory: workspacePath,
  });
  assert.equal(loaded.metadata.name, "demo-router");
});

test("genuinely missing skill still throws without refresh loops", async (t) => {
  const { workspacePath, port } = await createFixture(t);

  await assert.rejects(
    port.loadSkill({ name: "definitely-missing-skill", workingDirectory: workspacePath }),
    /Skill not found: definitely-missing-skill/,
  );
});
