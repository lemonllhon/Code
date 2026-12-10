import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentsFileMigration } from "./agentsFileMigration.js";
import { createSettingsSyncService } from "./settingsSyncService.js";

test("指令文件检测与复制跟随 Codex/Claude，保留覆盖、缺失与旧 Claude 接口", async () => {
  const root = await mkdtemp(join(tmpdir(), "lcode-agents-import-"));
  const previousCodexHome = process.env.CODEX_HOME;
  const previousHome = process.env.HOME;
  const previousProfile = process.env.USERPROFILE;
  process.env.CODEX_HOME = join(root, "custom-codex");
  process.env.HOME = root;
  process.env.USERPROFILE = root;
  try {
    await mkdir(join(root, ".claude"), { recursive: true });
    await mkdir(process.env.CODEX_HOME, { recursive: true });
    await writeFile(join(root, ".claude", "CLAUDE.md"), "claude instructions");
    await writeFile(join(process.env.CODEX_HOME, "AGENTS.md"), "codex instructions");
    const service = createAgentsFileMigration(() => root);
    const codex = await service.getAgentsFileMigrationStatus({ provider: "codex" });
    assert.equal(codex.sourcePath, join(process.env.CODEX_HOME, "AGENTS.md"));
    assert.equal(codex.targetExists, false);
    const result = await service.copyAgentsFileToLcodeAgentsFile({ provider: "codex" });
    assert.equal(result.sourcePath, codex.sourcePath);
    assert.equal(result.targetPath, codex.targetPath);
    assert.equal(await readFile(result.targetPath, "utf8"), "codex instructions");
    assert.equal(
      (await service.copyAgentsFileToLcodeAgentsFile({ provider: "claude" })).skippedReason,
      "targetExists",
    );
    const legacy = createSettingsSyncService({ settingService: {} as never });
    const claude = await legacy.getClaudeAgentsFileMigrationStatus({});
    assert.equal(claude.sourcePath, join(root, ".claude", "CLAUDE.md"));
    await legacy.copyClaudeAgentsFileToLcodeAgentsFile({ overwrite: true });
    assert.equal(await readFile(result.targetPath, "utf8"), "claude instructions");
    delete process.env.CODEX_HOME;
    const missing = await service.getAgentsFileMigrationStatus({ provider: "codex" });
    assert.equal(missing.sourcePath, join(root, ".codex", "AGENTS.md"));
    assert.equal(missing.supported, false);
    assert.equal(
      (await service.copyAgentsFileToLcodeAgentsFile({ provider: "codex", overwrite: true }))
        .skippedReason,
      "missingSource",
    );
    assert.equal(await readFile(result.targetPath, "utf8"), "claude instructions");
    assert.equal(await readFile(codex.sourcePath, "utf8"), "codex instructions");
    await assert.rejects(service.getAgentsFileMigrationStatus({ provider: "other" } as never));
    await assert.rejects(
      service.copyAgentsFileToLcodeAgentsFile({
        provider: "codex",
        sourcePath: "untrusted",
      } as never),
    );
    process.env.CODEX_HOME = join(root, "custom-codex");
    await rm(result.targetPath);
    const concurrent = await Promise.all([
      service.copyAgentsFileToLcodeAgentsFile({ provider: "codex" }),
      service.copyAgentsFileToLcodeAgentsFile({ provider: "claude" }),
    ]);
    assert.equal(concurrent.filter((item) => item.status === "copied").length, 1);
    assert.equal(concurrent.filter((item) => item.skippedReason === "targetExists").length, 1);
  } finally {
    for (const [name, value] of [
      ["CODEX_HOME", previousCodexHome],
      ["HOME", previousHome],
      ["USERPROFILE", previousProfile],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
});
