import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { appSettingsSchema } from "@lcode/shared";
import { createSettingService } from "./settingService.js";

for (const runtimeEnv of ["production", "test", undefined, "development"] as const) {
  test(`settings read only serializes debug output in development: ${runtimeEnv ?? "unset"}`, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "lcode-settings-logging-"));
    const envKeys = ["LCODE_DESKTOP_HOME_DIR", "LCODE_RUNTIME_ENV", "NODE_ENV"] as const;
    const previous = envKeys.map((key) => process.env[key]);
    process.env.LCODE_DESKTOP_HOME_DIR = directory;
    if (runtimeEnv === undefined) delete process.env.LCODE_RUNTIME_ENV;
    else process.env.LCODE_RUNTIME_ENV = runtimeEnv;
    const development = runtimeEnv === "development";
    process.env.NODE_ENV = development ? "production" : "development";
    try {
      const settings = appSettingsSchema.parse({ terminalFontFamily: "logging-regression-font" });
      const settingsDirectory = join(directory, ".lcode", "v2");
      await mkdir(settingsDirectory, { recursive: true });
      const settingsFile = join(settingsDirectory, "setting.json");
      const raw = JSON.stringify(settings);
      await writeFile(settingsFile, raw);

      t.mock.method(console, "log", () => {});
      const debug = t.mock.method(console, "debug", () => {});
      const stringify = t.mock.method(JSON, "stringify");
      const service = createSettingService();
      const first = await service.get();
      const second = await service.get();
      const serializationCalls = stringify.mock.calls.filter(
        ({ arguments: [value] }) =>
          value !== null &&
          typeof value === "object" &&
          "terminalFontFamily" in value &&
          value.terminalFontFamily === settings.terminalFontFamily,
      );
      const resultLogs = debug.mock.calls.filter((call) => call.arguments[1] === "read result:");

      assert.deepEqual(first, settings);
      assert.deepEqual(second, settings);
      assert.equal(serializationCalls.length, development ? 2 : 0);
      assert.equal(resultLogs.length, development ? 2 : 0);
      for (const call of resultLogs) {
        assert.deepEqual(JSON.parse(call.arguments[2] as string), settings);
      }
      assert.equal(await readFile(settingsFile, "utf8"), raw);
    } finally {
      envKeys.forEach((key, index) => {
        const value = previous[index];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      });
      await rm(directory, { recursive: true, force: true });
    }
  });
}
