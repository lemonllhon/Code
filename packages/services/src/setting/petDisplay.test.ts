import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { createSettingService } from "./settingService.js";

test("宠物显示由 SettingService 持久化，非法更新不改磁盘", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-pet-display-"));
  const previous = process.env.LCODE_DESKTOP_HOME_DIR;
  process.env.LCODE_DESKTOP_HOME_DIR = directory;
  try {
    const owner = createSettingService();
    for (const mode of ["off", "conversation", "quick", "desktop", "all"] as const) {
      await owner.update({ desktopPetDisplayMode: mode });
      assert.equal((await createSettingService().get()).desktopPetDisplayMode, mode);
    }
    const file = join(directory, ".lcode/v2/setting.json");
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
