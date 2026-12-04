import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CommandFileParser } from "./commandFileParser.js";
import { createCommandsService } from "./commandsService.js";

test("CommandFileParser preserves horizontal rules when no frontmatter exists and quotes YAML scalars", () => {
  const noFrontmatter = "# Title\r\n\r\n---\r\nMiddle\r\n---\r\nEnd";
  const parsed = CommandFileParser.parseCommandFile(noFrontmatter, "/tmp/demo.md");
  assert.ok(parsed);
  assert.equal(parsed.description, undefined);
  assert.ok(parsed.prompt.includes("# Title"));
  assert.ok(parsed.prompt.includes("Middle"));

  const generated = CommandFileParser.generateCommandFileContent({
    name: "demo",
    description: "Run: build # fast",
    argumentHint: "[target: prod]",
    prompt: "Execute task",
  });
  const reparsed = CommandFileParser.parseCommandFile(generated, "/tmp/demo.md");
  assert.equal(reparsed?.description, "Run: build # fast");
  assert.equal(reparsed?.argumentHint, "[target: prod]");
  assert.equal(reparsed?.prompt, "Execute task");
});

test("commandsService preserves old file on rename collision, merges .agents, separates scopes, and rejects traversal", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-commands-remediation-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const homeDir = join(root, "home");
  const workspacePath = join(root, "workspace");
  await mkdir(join(homeDir, ".lcode", "commands"), { recursive: true });
  await mkdir(join(workspacePath, ".lcode", "commands", "ops"), { recursive: true });
  await mkdir(join(workspacePath, ".agents", "commands"), { recursive: true });

  const previousHome = process.env.HOME;
  const previousDataBase = process.env.LCODE_DATA_BASE_DIR;
  process.env.HOME = homeDir;
  process.env.LCODE_DATA_BASE_DIR = homeDir;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousDataBase === undefined) delete process.env.LCODE_DATA_BASE_DIR;
    else process.env.LCODE_DATA_BASE_DIR = previousDataBase;
  });

  // 同名命令分别存在于 user 与 workspace，以及 workspace .agents 中的额外命令
  await writeFile(join(homeDir, ".lcode", "commands", "review.md"), "User review prompt", "utf8");
  await writeFile(
    join(workspacePath, ".lcode", "commands", "review.md"),
    "Workspace review prompt",
    "utf8",
  );
  await writeFile(
    join(workspacePath, ".lcode", "commands", "ops", "deploy.md"),
    "Deploy prompt",
    "utf8",
  );
  await writeFile(
    join(workspacePath, ".agents", "commands", "agents-only.md"),
    "Agents prompt",
    "utf8",
  );

  const service = createCommandsService();
  const listed = await service.list({ workspacePath });
  const reviewCommands = listed.userCommands.filter((c) => c.name === "/review");
  assert.equal(reviewCommands.length, 2, "workspace and user /review must both remain visible");
  assert.ok(listed.userCommands.some((c) => c.name === "/ops:deploy"));
  assert.ok(listed.userCommands.some((c) => c.name === "/agents-only"));

  // 重命名冲突时不得删除原文件
  const { command: first } = await service.writeCommandFile({
    config: { name: "alpha", prompt: "Alpha content" },
    storageLevel: "project",
    workspacePath,
  });
  await service.writeCommandFile({
    config: { name: "beta", prompt: "Beta content" },
    storageLevel: "project",
    workspacePath,
  });
  await assert.rejects(
    service.updateCommandFile({
      commandId: first.id,
      oldFilePath: first.filePath,
      config: { name: "beta", prompt: "Overwrite attempt" },
      storageLevel: "project",
      workspacePath,
    }),
    /already exists/i,
  );
  await access(first.filePath);
  assert.equal(await readFile(first.filePath, "utf8"), "Alpha content");

  // 路径穿越必须被拒绝
  await assert.rejects(
    service.writeCommandFile({
      config: { name: "../../escape", prompt: "nope" },
      storageLevel: "project",
      workspacePath,
    }),
    /Invalid command file path/i,
  );
  await assert.rejects(
    service.deleteCommandFile({
      commandId: "bad",
      filePath: join(root, "outside.md"),
    }),
    /outside commands directory/i,
  );
});
