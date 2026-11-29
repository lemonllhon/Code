import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { getDefaultStartupScene } from "@lcode/shared/startup-animation";
import { createObservableSettingService } from "./observableSettingService.js";
import { createSettingService } from "./settingService.js";

test("启动设置在共享文件锁内合并，本次写入只修改对应字段或预设", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-startup-settings-"));
  const previous = process.env.LCODE_DESKTOP_HOME_DIR;
  process.env.LCODE_DESKTOP_HOME_DIR = directory;
  try {
    const first = createObservableSettingService(createSettingService());
    const second = createSettingService();
    const events: (readonly string[])[] = [];
    first.onDidUpdate(({ keys }) => events.push(keys));
    const aemeath = { ...getDefaultStartupScene("aemeath"), accent: "#123456" };
    const baili = { ...getDefaultStartupScene("baili"), accent: "#654321" };

    await Promise.all([
      first.updateStartupAnimation({
        type: "saveScene",
        preset: "aemeath",
        scene: aemeath,
        expectedScene: null,
      }),
      second.updateStartupAnimation({
        type: "saveScene",
        preset: "baili",
        scene: baili,
        expectedScene: null,
      }),
      second.updateStartupAnimation({ type: "preferences", volume: 0.75 }),
      first.updateStartupAnimation({ type: "preferences", mode: "off" }),
    ]);
    assert.deepEqual((await second.get()).desktopStartupAnimation, {
      mode: "off",
      preset: "baili",
      volume: 0.75,
      scenes: { aemeath, baili },
    });

    const replacement = { ...aemeath, accent: "#abcdef" };
    const changed = { ...aemeath, background: "#010203" };
    const file = join(directory, ".lcode/v2/setting.json");
    await second.updateStartupAnimation({
      type: "saveScene",
      preset: "aemeath",
      scene: changed,
      expectedScene: aemeath,
    });
    const beforeConflict = await readFile(file, "utf8");
    assert.deepEqual(
      await first.updateStartupAnimation({
        type: "saveScene",
        preset: "aemeath",
        scene: replacement,
        expectedScene: aemeath,
      }),
      { status: "conflict", currentScene: changed },
    );
    assert.deepEqual(
      await first.updateStartupAnimation({ type: "restoreBaili", expectedScene: null }),
      { status: "conflict", currentScene: baili },
    );
    assert.equal(await readFile(file, "utf8"), beforeConflict);
    assert.equal(
      (
        await first.updateStartupAnimation({
          type: "saveScene",
          preset: "aemeath",
          scene: replacement,
          expectedScene: changed,
        })
      ).status,
      "applied",
    );
    await first.updateStartupAnimation({ type: "restoreBaili", expectedScene: baili });
    assert.deepEqual((await createSettingService().get()).desktopStartupAnimation, {
      mode: "off",
      preset: "baili",
      volume: 0.75,
      scenes: { aemeath: replacement },
    });
    const before = await readFile(file, "utf8");
    await assert.rejects(first.updateStartupAnimation({ type: "preferences", volume: 2 }));
    await assert.rejects(
      first.updateStartupAnimation({ type: "preferences", scenes: {} } as never),
    );
    assert.equal(await readFile(file, "utf8"), before);
    assert.deepEqual(
      events,
      Array.from({ length: 4 }, () => ["desktopStartupAnimation"]),
    );
  } finally {
    if (previous === undefined) delete process.env.LCODE_DESKTOP_HOME_DIR;
    else process.env.LCODE_DESKTOP_HOME_DIR = previous;
    const target = await realpath(directory);
    assert.ok(target.startsWith((await realpath(tmpdir())) + sep));
    await rm(target, { recursive: true, force: true });
  }
});
