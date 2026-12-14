import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadLCodeAgentProfiles } from "./subagents.js";

test("loadLCodeAgentProfiles hot-reads newly added roles, autoRoleDelegation, and workspace disables", async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), "lcode-bootstrap-role-roster-"));
  const storageRoot = join(tempRoot, "storage");
  const workingDirectory = join(tempRoot, "workspace");

  try {
    await mkdir(join(storageRoot, "agents"), { recursive: true });
    await mkdir(join(storageRoot, "v2"), { recursive: true });
    await mkdir(join(workingDirectory, ".lcode", "agents"), { recursive: true });

    const initial = await loadLCodeAgentProfiles({ storageRoot, workingDirectory });
    assert.equal(initial.autoRoleDelegation, true);
    assert.equal(initial.profiles.length, 0);

    // 模拟运行期在设置页写入用户角色、工作区角色，并关闭自动分工且禁用工作区角色
    await writeFile(
      join(storageRoot, "agents", "product_manager.md"),
      [
        "---",
        "name: product_manager",
        "description: 产品经理",
        "disallowedTools:",
        "  - Edit",
        "  - Write",
        "---",
        "",
        "负责需求拆解与验收标准。",
      ].join("\n"),
      "utf8",
    );
    await writeFile(
      join(workingDirectory, ".lcode", "agents", "ui_designer.md"),
      ["---", "name: ui_designer", "description: 交互设计师", "---", "", "负责界面规范评审。"].join(
        "\n",
      ),
      "utf8",
    );
    await writeFile(
      join(storageRoot, "v2", "agents-state.json"),
      JSON.stringify(
        {
          version: 2,
          autoRoleDelegation: false,
          disabledAgentIds: ["user:workspace:ui_designer"],
        },
        null,
        2,
      ),
      "utf8",
    );

    const refreshed = await loadLCodeAgentProfiles({ storageRoot, workingDirectory });
    assert.equal(refreshed.autoRoleDelegation, false);
    assert.deepEqual(
      refreshed.profiles.map((profile) => profile.name),
      ["product_manager"],
    );
    assert.deepEqual(refreshed.profiles[0]?.disallowedTools, ["Edit", "Write"]);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
