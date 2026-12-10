import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Hook } from "@lcode/shared";
import { createHooksService } from "./hooksService.js";
import { fromLegacyHooksConfig } from "./workspaceHookSettingsModel.js";

test("hooksService supports user-only save without polluting workspace, validates schema, isolates user root enabled, and preserves sibling disabled hooks", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-hooks-remediation-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const dataBaseDir = join(root, "data-base");
  const cleanWorkspace = join(root, "clean-workspace");
  await mkdir(cleanWorkspace, { recursive: true });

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

  const service = createHooksService();

  // 1. 保存用户级 hook 不应在干净仓库中创建 .lcode/config.json
  const userHook: Hook = {
    id: "u1",
    event: "PreToolUse",
    type: "command",
    command: "echo ok",
    timeout: 30,
    enabled: true,
    editable: true,
    location: { source: "zcode", scope: "user", directoryPath: "" },
  };
  await service.saveHooks({ workspacePath: cleanWorkspace, hooks: [userHook] });
  await assert.rejects(access(join(cleanWorkspace, ".lcode", "config.json")));

  // 2. 无 workspacePath 时仍可加载和保存用户级 hooks
  const userOnlyLoaded = await service.loadHooks({});
  assert.equal(userOnlyLoaded.hooks.length, 1);
  assert.equal(userOnlyLoaded.hooks[0]?.command, "echo ok");

  // 3. 项目 hooks.enabled=false 不应把用户级 hooks 显示为禁用
  await mkdir(join(cleanWorkspace, ".lcode"), { recursive: true });
  await writeFile(
    join(cleanWorkspace, ".lcode", "config.json"),
    JSON.stringify({ hooks: { enabled: false, events: {} } }),
    "utf8",
  );
  const withDisabledProject = await service.loadHooks({ workspacePath: cleanWorkspace });
  const loadedUserHook = withDisabledProject.hooks.find((h) => h.location?.scope === "user");
  assert.equal(loadedUserHook?.enabled, true);

  // 4. 根级 hooks.enabled 从 false 翻转为 true 时，同文件未勾选的兄弟 hook 不应被连带启用
  const userConfigPath = join(dataBaseDir, ".lcode", "cli", "config.json");
  await writeFile(
    userConfigPath,
    JSON.stringify({
      hooks: {
        enabled: false,
        events: {
          PreToolUse: [
            {
              hooks: [
                { type: "command", command: "echo A", enabled: true },
                { type: "command", command: "echo B", enabled: true },
              ],
            },
          ],
        },
      },
    }),
    "utf8",
  );
  const beforeFlip = await service.loadHooks({});
  assert.equal(beforeFlip.hooks.length, 2);
  assert.equal(beforeFlip.hooks[0]?.enabled, false);
  assert.equal(beforeFlip.hooks[1]?.enabled, false);
  await service.saveHooks({
    hooks: [{ ...beforeFlip.hooks[0]!, enabled: true }, beforeFlip.hooks[1]!],
  });
  const afterFlip = await service.loadHooks({});
  assert.equal(afterFlip.hooks.find((h) => h.command === "echo A")?.enabled, true);
  assert.equal(afterFlip.hooks.find((h) => h.command === "echo B")?.enabled, false);

  // 5. 非法 schema 在落盘前被拦截，原 config.json 保持不变
  const beforeInvalidRaw = await readFile(userConfigPath, "utf8");
  await assert.rejects(
    service.saveHooks({
      hooks: [{ ...userHook, timeout: -5 }],
    }),
    /Invalid hook configuration/i,
  );
  assert.equal(await readFile(userConfigPath, "utf8"), beforeInvalidRaw);
});

test("fromLegacyHooksConfig preserves custom fields and scopes async/shell to command hooks", () => {
  const hooks = fromLegacyHooksConfig({
    legacyConfig: {
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              {
                type: "process",
                command: "node",
                args: ["check.mjs"],
                async: true,
                shell: "/bin/sh",
                extraFlag: "keep-me",
              },
            ],
          },
        ],
      },
    },
    location: { source: "claude", scope: "user", directoryPath: "/tmp/.claude" },
    isHookEvent: (value): value is Hook["event"] => value === "PreToolUse",
  });
  assert.equal(hooks.length, 1);
  assert.equal(hooks[0]?.async, undefined);
  assert.equal(hooks[0]?.shell, undefined);
  assert.deepEqual(hooks[0]?.custom, { extraFlag: "keep-me" });
});
