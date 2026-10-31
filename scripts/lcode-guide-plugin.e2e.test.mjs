import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

const exec = promisify(execFile);
const bundle = resolve(import.meta.dirname, "../apps/lcode-cli/packages/cli/dist/lcode.cjs");

// 先执行 pnpm --dir apps/lcode-cli --filter @lcode/cli build，再验证真实命令行与全新 profile。
test(
  "真实构建的 CLI 在干净资料根提供 /guide 与六个 Lemon 指南技能",
  { timeout: 30000 },
  async (t) => {
    assert.equal((await stat(bundle)).isFile(), true);
    const root = await mkdtemp(join(tmpdir(), "lcode-guide-cli-e2e-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const run = async (...args) => {
      const { stdout } = await exec(process.execPath, [bundle, ...args, "--json"], {
        cwd: root,
        env: { ...process.env, LCODE_DATA_BASE_DIR: root, HOME: root, USERPROFILE: root },
        maxBuffer: 8 * 1024 * 1024,
        timeout: 15000,
      });
      return JSON.parse(stdout);
    };
    const result = await run("commands", "inspect", "guide");
    assert.equal(result.command.metadata.source, "plugin");
    assert.deepEqual(result.command.metadata.skills, ["lcode-guide:lcode-configuration-guide"]);
    const pluginRoot = dirname(dirname(result.command.metadata.path));
    assert.equal(
      pluginRoot,
      join(root, ".lcode/cli/plugins/cache/lcode-plugins-official/lcode-guide/0.1.0"),
    );
    const manifest = JSON.parse(
      await readFile(join(pluginRoot, ".lcode-plugin/plugin.json"), "utf8"),
    );
    assert.equal(manifest.author.name, "Lemon");
    assert.equal(manifest.version, "0.1.0");
    const skills = await run("skills", "list");
    assert.equal(skills.skills.filter((skill) => skill.pluginName === "lcode-guide").length, 6);
    assert.deepEqual(skills.diagnostics, []);
  },
);
