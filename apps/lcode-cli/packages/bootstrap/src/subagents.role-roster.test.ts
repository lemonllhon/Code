import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { SPECIALIST_ROLE_PRESETS } from "@lcode/shared/specialist-role-presets";
import { loadLCodeAgentProfiles } from "./subagents.js";

test("loadLCodeAgentProfiles includes 10 built-in specialist roles, respects overrides/disables, and supports skipMigration hot-reads", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "lcode-bootstrap-role-roster-"));
  const storageRoot = join(tempRoot, "storage");
  const workingDirectory = join(tempRoot, "workspace");

  try {
    await mkdir(join(storageRoot, "agents"), { recursive: true });
    await mkdir(join(storageRoot, "v2"), { recursive: true });
    await mkdir(join(workingDirectory, ".lcode", "agents"), { recursive: true });

    // 1. 开箱默认加载全部 10 个内置增强版专业角色，默认自动分工开启
    const initial = await loadLCodeAgentProfiles({ storageRoot, workingDirectory });
    assert.equal(initial.autoRoleDelegation, true);
    assert.equal(initial.profiles.length, SPECIALIST_ROLE_PRESETS.length);
    const builtInReviewer = initial.profiles.find((p) => p.name === "reviewer");
    assert.equal(builtInReviewer?.source, "built-in");
    assert.deepEqual(builtInReviewer?.disallowedTools, ["Edit", "Write", "NotebookEdit"]);
    assert.equal(builtInReviewer?.permissionMode, "plan");
    assert.equal(builtInReviewer?.maxTurns, 14);
    const builtInPm = initial.profiles.find((p) => p.name === "product_manager");
    assert.equal(builtInPm?.permissionMode, "plan");
    assert.equal(builtInPm?.maxTurns, 10);
    const builtInBackend = initial.profiles.find((p) => p.name === "backend");
    assert.equal(builtInBackend?.permissionMode, undefined);
    assert.equal(builtInBackend?.maxTurns, 18);

    // 2. 模拟运行期用户覆盖 product_manager、禁用内置 devops、禁用同名工作区 ui_designer、覆写 architect 模型、关闭自动分工
    await writeFile(
      join(storageRoot, "agents", "product_manager.md"),
      [
        "---",
        "name: product_manager",
        "description: 自定义产品经理",
        "disallowedTools:",
        "  - Edit",
        "  - Write",
        "---",
        "",
        "按自定义产品规范梳理需求。",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      join(workingDirectory, ".lcode", "agents", "ui_designer.md"),
      [
        "---",
        "name: ui_designer",
        "description: 被禁用的工作区设计师",
        "---",
        "",
        "不会生效。",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      join(storageRoot, "v2", "agents-state.json"),
      JSON.stringify(
        {
          version: 2,
          autoRoleDelegation: false,
          builtInModelSelectionOverrides: {
            architect: { providerId: "openai", modelId: "gpt-5.4" },
          },
          disabledAgentIds: ["built-in:built-in:devops", "user:workspace:ui_designer"],
        },
        null,
        2,
      ),
      "utf8",
    );

    const refreshed = await loadLCodeAgentProfiles({
      storageRoot,
      workingDirectory,
      skipMigration: true,
    });
    assert.equal(refreshed.autoRoleDelegation, false);
    // 禁用 built-in devops 与 user:workspace:ui_designer（后者同时阻止回退内置 ui_designer）
    assert.equal(
      refreshed.profiles.some((p) => p.name === "devops"),
      false,
    );
    assert.equal(
      refreshed.profiles.some((p) => p.name === "ui_designer"),
      false,
    );
    // 用户自定义 product_manager 无损覆盖内置同名角色且不重复
    const pmMatches = refreshed.profiles.filter((p) => p.name === "product_manager");
    assert.equal(pmMatches.length, 1);
    assert.equal(pmMatches[0]?.source, "user");
    assert.equal(pmMatches[0]?.description, "自定义产品经理");
    // 内置 architect 读取到可选模型覆写
    const architect = refreshed.profiles.find((p) => p.name === "architect");
    assert.equal(architect?.modelSelection?.modelId, "gpt-5.4");
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
