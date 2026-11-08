import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { createSettingService } from "./settingService.js";

test("宠物显示由 SettingService 持久化，非法更新不改磁盘", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-pet-display-"));
  const previous = process.env.LCODE_DESKTOP_HOME_DIR;
  process.env.LCODE_DESKTOP_HOME_DIR = directory;
  try {
    // 仅会话位置已移除：旧持久化值 conversation 冷读迁移为 off，不拒绝整份设置。
    const file = join(directory, ".lcode/v2/setting.json");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ desktopPetDisplayMode: "conversation" }));
    assert.equal((await createSettingService().get()).desktopPetDisplayMode, "off");
    const owner = createSettingService();
    for (const mode of ["off", "quick", "desktop", "all"] as const) {
      await owner.update({ desktopPetDisplayMode: mode });
      assert.equal((await createSettingService().get()).desktopPetDisplayMode, mode);
    }
    const before = await readFile(file, "utf8");
    await assert.rejects(owner.update({ desktopPetDisplayMode: "unknown" } as never));
    assert.equal(await readFile(file, "utf8"), before);
  } finally {
    if (previous === undefined) delete process.env.LCODE_DESKTOP_HOME_DIR;
    else process.env.LCODE_DESKTOP_HOME_DIR = previous;
    const target = await realpath(directory);
    assert.ok(target.startsWith((await realpath(tmpdir())) + sep));
    await rm(target, { recursive: true, force: true });
  }
});
