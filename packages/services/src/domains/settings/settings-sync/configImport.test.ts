import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSettingsSyncService } from "./settingsSyncService.js";
import { createMcpSyncService } from "#src/domains/extensions/mcp-sync/mcpSyncService.js";
import { createCommandsService } from "#src/domains/extensions/commands/commandsService.js";
import { createHooksService } from "#src/domains/extensions/hooks/hooksService.js";

test("settings import preserves malformed target bytes and concurrent independent MCP changes", async (t) => {
  const workspacePath = await mkdtemp(join(tmpdir(), "lcode-config-import-"));
  t.after(() => rm(workspacePath, { recursive: true, force: true }));
  const previousHome = process.env.HOME;
  process.env.HOME = workspacePath;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
  });
  const path = join(workspacePath, ".lcode", "config.json");
  await mkdir(join(workspacePath, ".lcode"));
  await writeFile(
    join(workspacePath, ".mcp.json"),
    JSON.stringify({ mcpServers: { imported: { command: "fixture" } } }),
  );
  const sync = createSettingsSyncService({ settingService: {} as never });
  const importOne = () =>
    sync.importSelected({
      workspacePath,
      selections: [
        {
          agent: "claudeCode",
          category: "mcpServers",
          sourceScope: "project",
          targetScope: "project",
        },
      ],
    });
  for (const malformed of ['{"preserve":true,', "[]"]) {
    await writeFile(path, malformed);
    const imported = await importOne();
    assert.equal(imported.failedCount, 1);
    assert.equal(await readFile(path, "utf8"), malformed);
  }
  await writeFile(path, '{"preserve":true}');
  const service = createMcpSyncService();
  const names = Array.from({ length: 8 }, (_, i) => "manual" + i);
  await Promise.all([
    importOne(),
    ...names.map((name) =>
      service.saveMcpToUserDirectory({
        action: "upsert",
        source: "zcodeagentmcp",
        projectPath: workspacePath,
        name,
        config: { command: "fixture" },
      }),
    ),
  ]);
  const value = JSON.parse(await readFile(path, "utf8"));
  assert.equal(value.preserve, true);
  assert.deepEqual(Object.keys(value.mcp.servers).sort(), ["imported", ...names]);
  const commands = createCommandsService();
  const globalPath = join(workspacePath, ".lcode", "cli", "config.json");
  await mkdir(join(workspacePath, ".lcode", "cli"), { recursive: true });
  await writeFile(globalPath, "[");
  const setEnabled = () =>
    commands.setCommandEnabled({ commandId: "fixture", filePath: "fixture", enabled: false });
  await assert.rejects(setEnabled());
  assert.equal(await readFile(globalPath, "utf8"), "[");
  await writeFile(globalPath, "{}");
  await Promise.all([
    setEnabled(),
    service.saveMcpToUserDirectory({
      action: "upsert",
      source: "zcodeagentmcp",
      name: "global",
      config: { command: "fixture" },
    }),
  ]);
  const global = JSON.parse(await readFile(globalPath, "utf8"));
  assert.ok(global.command.fixture);
  assert.ok(global.mcp.servers.global);
  const hooks = createHooksService();
  await writeFile(path, "[");
  await assert.rejects(hooks.saveHooks({ workspacePath, hooks: [] }));
  assert.equal(await readFile(path, "utf8"), "[");
});
