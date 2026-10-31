import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

const exec = promisify(execFile);
const repo = resolve(import.meta.dirname, "..");
const cli = join(repo, "apps/lcode-cli/packages/cli/dist/lcode.cjs");
const hostRequire = createRequire(
  new URL("../apps/lcode-cli/packages/node-repl-host/package.json", import.meta.url),
);
const { Client } = await import(
  pathToFileURL(hostRequire.resolve("@modelcontextprotocol/client")).href
);
const { StdioClientTransport } = await import(
  pathToFileURL(hostRequire.resolve("@modelcontextprotocol/client/stdio")).href
);

// 前置：构建当前 CLI；全流程只使用临时 profile、源码、开发市场和无副作用 MCP 骨架。
test(
  "真实 CLI 的创建器完成创建/校验/安装/更新，保留停用、配置和 data",
  { timeout: 60000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lemon creators cli "));
    t.after(() => rm(root, { recursive: true, force: true }));
    const profile = join(root, "profile");
    const env = { ...process.env, LCODE_DATA_BASE_DIR: profile, HOME: root, USERPROFILE: root };
    const run = async (file, args) => {
      const { stdout } = await exec(process.execPath, [file, ...args], {
        cwd: root,
        env,
        timeout: 20000,
        maxBuffer: 8 * 1024 * 1024,
      });
      return JSON.parse(stdout);
    };
    const runCli = (...args) => run(cli, [...args, "--json"]);
    const pluginCommand = await runCli("commands", "inspect", "create-plugin");
    const skillCommand = await runCli("commands", "inspect", "create-skill");
    assert.deepEqual(pluginCommand.command.metadata.skills, ["plugin-creator:plugin-creator"]);
    assert.deepEqual(skillCommand.command.metadata.skills, ["skill-creator:skill-creator"]);
    const pluginCreator = join(
      dirname(dirname(pluginCommand.command.metadata.path)),
      "skills/plugin-creator/scripts",
    );
    const skillCreator = join(
      dirname(dirname(skillCommand.command.metadata.path)),
      "skills/skill-creator/scripts",
    );
    const created = await run(join(pluginCreator, "create-basic-plugin.mjs"), [
      "fixture-reviewer",
      "--path",
      join(root, "sources"),
      "--description",
      "Explain this fixture's review workflow",
      "--with-skills",
      "--with-commands",
      "--with-mcp",
      "--with-hooks",
    ]);
    assert.equal(created.installed, false);
    assert.equal(created.capabilityVerified, false);
    const checked = await run(join(pluginCreator, "validate-plugin.mjs"), [
      created.pluginPath,
      "--cli",
      cli,
    ]);
    assert.equal(checked.cliValidated, true);
    const market = await run(join(pluginCreator, "upsert-dev-marketplace.mjs"), [
      created.pluginPath,
      "--name-zh",
      "夹具审查器",
    ]);
    await runCli("plugins", "marketplace", "add", market.marketplaceRoot);
    await runCli("plugins", "install", market.pluginId);
    let installed = (await runCli("plugins", "list")).find((p) => p.id === market.pluginId);
    assert.ok(installed);
    assert.equal(installed.version, "0.1.0");
    assert.equal(installed.enabled, true);
    assert.equal(
      (await runCli("skills", "list")).skills.some(
        (s) => s.qualifiedName === "fixture-reviewer:fixture-reviewer",
      ),
      true,
    );
    assert.ok(
      (await runCli("commands", "inspect", "fixture-reviewer-help")).command.content.length > 0,
    );

    const client = new Client(
      { name: "creator-scaffold-check", version: "1" },
      // 普通 stdio 配置由 LCode 自动协商；骨架只实现 initialize，不冒充 modern discover。
      { versionNegotiation: { mode: "auto", probe: { timeoutMs: 5000 } } },
    );
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(installed.rootPath, "scripts/mcp-server.mjs")],
      cwd: root,
      env,
    });
    try {
      await client.connect(transport);
      assert.equal(client.getServerVersion().name, "fixture-reviewer");
      assert.deepEqual((await client.listTools()).tools, []);
      await client.ping();
    } finally {
      await client.close();
    }

    assert.equal(relative(root, installed.dataPath).startsWith(".."), false);
    await mkdir(installed.dataPath, { recursive: true });
    const dataFile = join(installed.dataPath, "retained.txt");
    await writeFile(dataFile, "retained fixture data");
    await runCli("plugins", "disable", market.pluginId);
    const configPath = join(profile, ".lcode/cli/config.json");
    const config = JSON.parse(await readFile(configPath, "utf8"));
    config.plugins.options ??= {};
    config.plugins.options[market.pluginId] = { retained: "fixture option" };
    await writeFile(configPath, JSON.stringify(config));
    const sourceManifestPath = join(created.pluginPath, ".lcode-plugin/plugin.json");
    const manifest = JSON.parse(await readFile(sourceManifestPath, "utf8"));
    manifest.version = "0.1.1";
    await writeFile(sourceManifestPath, JSON.stringify(manifest));
    await run(join(pluginCreator, "upsert-dev-marketplace.mjs"), [created.pluginPath]);
    await runCli("plugins", "marketplace", "update", market.marketplaceId);
    await runCli("plugins", "update", market.pluginId);
    installed = (await runCli("plugins", "list")).find((p) => p.id === market.pluginId);
    assert.equal(installed.version, "0.1.1");
    assert.equal(installed.enabled, false);
    assert.equal(await readFile(dataFile, "utf8"), "retained fixture data");
    assert.deepEqual(
      JSON.parse(await readFile(configPath, "utf8")).plugins.options[market.pluginId],
      { retained: "fixture option" },
    );

    const skill = await run(join(skillCreator, "init-skill.mjs"), [
      "fixture-check",
      "--path",
      join(root, ".lcode/skills"),
      "--description",
      "Check this fixture when the user requests its review",
      "--resources",
      "references",
    ]);
    assert.equal(skill.modelEvaluated, false);
    const skillCheck = await run(join(skillCreator, "validate-skill.mjs"), [skill.skillPath]);
    assert.equal(skillCheck.valid, true);
    assert.equal(
      (await runCli("skills", "list")).skills.some((s) => s.name === "fixture-check"),
      true,
    );
  },
);
