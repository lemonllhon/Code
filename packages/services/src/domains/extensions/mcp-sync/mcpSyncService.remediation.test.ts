import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createMcpSyncService } from "./mcpSyncService.js";

test("mcpSyncService respects .agents location on delete/update, seeds .agents on first .lcode write, and normalizes legacy enable", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-mcp-remediation-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const dataBaseDir = join(root, "data-base");
  const workspacePath = join(root, "workspace");
  await mkdir(join(workspacePath, ".agents"), { recursive: true });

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

  const agentsFile = join(workspacePath, ".agents", "mcp.json");
  await writeFile(
    agentsFile,
    JSON.stringify({
      mcpServers: {
        alpha: { command: "npx", args: ["alpha"] },
        beta: { command: "npx", args: ["beta"] },
      },
    }),
    "utf8",
  );

  const service = createMcpSyncService();
  const loaded = await service.loadMcpFromUserDirectory({ workspacePath });
  const alpha = loaded.servers.find((s) => s.name === "alpha")!;
  assert.equal(alpha.location?.source, "agents");

  // 1. 删除 .agents/mcp.json 中的 server 应直接修改 .agents/mcp.json，刷新后不复活
  await service.saveMcpToUserDirectory({
    action: "delete",
    source: "zcodeagentmcp",
    name: "alpha",
    projectPath: workspacePath,
    location: alpha.location,
  });
  const afterDelete = await service.loadMcpFromUserDirectory({ workspacePath });
  assert.deepEqual(
    afterDelete.servers.map((s) => s.name),
    ["beta"],
  );

  // 2. 新增 server 到默认 .lcode/config.json 时，保留原有 .agents 中的 beta，且规范化 legacy enable -> enabled
  await service.saveMcpToUserDirectory({
    action: "upsert",
    source: "zcodeagentmcp",
    name: "gamma",
    projectPath: workspacePath,
    config: { command: "npx", args: ["gamma"], enable: false },
  });
  const afterAdd = await service.loadMcpFromUserDirectory({ workspacePath });
  assert.deepEqual(afterAdd.servers.map((s) => s.name).sort(), ["beta", "gamma"]);
  const lcodeConfig = JSON.parse(
    await readFile(join(workspacePath, ".lcode", "config.json"), "utf8"),
  ) as { mcp: { servers: Record<string, Record<string, unknown>> } };
  assert.equal(lcodeConfig.mcp.servers.gamma?.enable, undefined);
  assert.equal(lcodeConfig.mcp.servers.gamma?.enabled, false);
});
