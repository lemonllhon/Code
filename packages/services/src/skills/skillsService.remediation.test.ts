import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSkillsService } from "./skillsService.js";

test("skillsService discovers official cache skills, respects workspace plugin overrides, and protects config.json on writeSkillMode", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-skills-remediation-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const dataBaseDir = join(root, "data-base");
  const workspacePath = join(root, "workspace");
  await mkdir(workspacePath, { recursive: true });

  const previousDataBase = process.env.LCODE_DATA_BASE_DIR;
  const previousHome = process.env.HOME;
  process.env.LCODE_DATA_BASE_DIR = dataBaseDir;
  process.env.HOME = dataBaseDir;
  t.after(() => {
    if (previousDataBase === undefined) delete process.env.LCODE_DATA_BASE_DIR;
    else process.env.LCODE_DATA_BASE_DIR = previousDataBase;
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
  });

  // 构造 cache/lcode-plugins-official 下的内置插件（包含默认 skills/ 和 manifest.skills 额外路径）
  const pluginRoot = join(
    dataBaseDir,
    ".lcode",
    "cli",
    "plugins",
    "cache",
    "lcode-plugins-official",
    "skill-creator",
    "0.1.0",
  );
  await mkdir(join(pluginRoot, ".lcode-plugin"), { recursive: true });
  await mkdir(join(pluginRoot, "skills", "skill-creator"), { recursive: true });
  await mkdir(join(pluginRoot, "extra-skills", "bonus-helper"), { recursive: true });
  await writeFile(
    join(pluginRoot, ".lcode-plugin", "plugin.json"),
    JSON.stringify({ name: "skill-creator", skills: ["extra-skills"] }),
    "utf8",
  );
  await writeFile(
    join(pluginRoot, "skills", "skill-creator", "SKILL.md"),
    "---\nname: skill-creator\ndescription: Build skills\n---\nBody\n",
    "utf8",
  );
  await writeFile(
    join(pluginRoot, "extra-skills", "bonus-helper", "SKILL.md"),
    "---\nname: bonus-helper\ndescription: Extra helper\n---\nBody\n",
    "utf8",
  );

  // 工作区自定义插件通过 .lcode/config.json 启用
  const customPluginRoot = join(root, "custom-plugin");
  await mkdir(join(customPluginRoot, ".lcode-plugin"), { recursive: true });
  await mkdir(join(customPluginRoot, "skills", "ws-only-skill"), { recursive: true });
  await writeFile(
    join(customPluginRoot, ".lcode-plugin", "plugin.json"),
    JSON.stringify({ name: "ws-plugin" }),
    "utf8",
  );
  await writeFile(
    join(customPluginRoot, "skills", "ws-only-skill", "SKILL.md"),
    "---\nname: ws-only-skill\ndescription: Workspace plugin skill\n---\nBody\n",
    "utf8",
  );
  await mkdir(join(workspacePath, ".lcode"), { recursive: true });
  await writeFile(
    join(workspacePath, ".lcode", "config.json"),
    JSON.stringify({ plugins: { dirs: [customPluginRoot] } }),
    "utf8",
  );

  // 写入带其他字段的 user config.json
  const userConfigPath = join(dataBaseDir, ".lcode", "cli", "config.json");
  await mkdir(join(dataBaseDir, ".lcode", "cli"), { recursive: true });
  await writeFile(userConfigPath, JSON.stringify({ preserveMe: 42 }), "utf8");

  const service = createSkillsService();
  const listed = await service.list({ workspacePath });
  const names = listed.skills.map((s) => s.name);
  assert.ok(names.includes("skill-creator"), `expected skill-creator in ${names.join(",")}`);
  assert.ok(names.includes("bonus-helper"), `expected bonus-helper in ${names.join(",")}`);
  assert.ok(names.includes("ws-only-skill"), `expected ws-only-skill in ${names.join(",")}`);

  // setMode 保留 config.json 其他字段
  const skillCreator = listed.skills.find((s) => s.name === "skill-creator")!;
  await service.setMode({ workspacePath, skillId: skillCreator.id, mode: "manual" });
  const afterMode = JSON.parse(await readFile(userConfigPath, "utf8")) as Record<string, unknown>;
  assert.equal(afterMode.preserveMe, 42);

  // config.json 损坏时拒绝写入且不覆盖原文件
  await writeFile(userConfigPath, "{broken", "utf8");
  await assert.rejects(
    service.setMode({ workspacePath, skillId: skillCreator.id, mode: "disabled" }),
  );
  assert.equal(await readFile(userConfigPath, "utf8"), "{broken");
});
