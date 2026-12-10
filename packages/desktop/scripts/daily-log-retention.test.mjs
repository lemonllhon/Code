import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { cleanupFixtureDirectory, desktopRoot, loadSource } from "./main-runtime-test-fixture.mjs";

// 只暴露保留逻辑本身：整个 @lcode/shared/node 入口会拉入无关模块并依赖测试未提供的 os API。
const sharedNodeStub = `export { cleanupDiagnosticFiles, createDailyDiagnosticQueue, formatLocalDiagnosticDay } from ${JSON.stringify(
  resolve(desktopRoot, "../shared/src/node/dailyDiagnosticRetention.ts").replaceAll("\\", "/"),
)};`;

async function fixture(t, prefix) {
  const cache = join(desktopRoot, "node_modules/.cache");
  await mkdir(cache, { recursive: true });
  const directory = await mkdtemp(join(cache, prefix));
  t.after(() => cleanupFixtureDirectory(directory));
  return directory;
}

test("Main logger cleans before its first persisted line and on midnight without restarting", async (t) => {
  const directory = await fixture(t, "daily-logger-");
  t.mock.timers.enable({ apis: ["Date"], now: new Date(2026, 9, 29, 23, 59).getTime() });
  const logDir = join(directory, "logs");
  await mkdir(logDir);
  await writeFile(join(logDir, "2026-10-28.log"), "old");
  await writeFile(join(logDir, "2026-10-29.log"), "existing\n");
  const { logger, testElectron } = await loadSource(t, "src/main/telemetry/logger.ts", {
    electron: `export const app={configDir:${JSON.stringify(directory)}};`,
    "@lcode/services/desktop-main": `import {app} from 'electron';export const getAppConfigDir=()=>app.configDir; export const maybeThrowInjectedFsFault=()=>{};`,
    "@lcode/shared/node": sharedNodeStub,
    "node:os": `export const homedir=()=>${JSON.stringify(directory)};`,
  });
  t.mock.method(console, "log", () => {});
  logger.info("first");
  logger.fromRenderer("info", ["second"]);
  await logger.flush();
  assert.deepEqual(await readdir(logDir), ["2026-10-29.log"]);
  assert.match(
    await readFile(join(logDir, "2026-10-29.log"), "utf8"),
    /^existing\n.*first\n.*second\n$/,
  );
  t.mock.timers.setTime(new Date(2026, 9, 30).getTime());
  logger.info("new day");
  await logger.flush();
  assert.deepEqual(await readdir(logDir), ["2026-10-30.log"]);
  assert.match(await readFile(join(logDir, "2026-10-30.log"), "utf8"), /new day/);
  const switched = join(directory, "switched");
  await mkdir(join(switched, "logs"), { recursive: true });
  await writeFile(join(switched, "logs/2026-10-29.log"), "old in switched root");
  testElectron.app.configDir = switched;
  logger.info("switched root");
  await logger.flush();
  assert.deepEqual(await readdir(join(switched, "logs")), ["2026-10-30.log"]);
});

test("crash bootstrap restores only today's stable dumps before ARMS while keeping live state", async (t) => {
  const directory = await fixture(t, "daily-crash-");
  const now = new Date(2026, 9, 30, 12);
  t.mock.timers.enable({ apis: ["Date"], now: now.getTime() });
  const live = join(
    directory,
    "crash/live",
    process.platform === "win32" ? "reports" : "completed",
  );
  await mkdir(live, { recursive: true });
  for (const [name, time] of [
    ["yesterday.dmp", new Date(2026, 9, 29, 12)],
    ["today.dmp", new Date(now.getTime() - 2000)],
  ]) {
    await writeFile(join(live, name), "fixture dump");
    await utimes(join(live, name), time, time);
  }
  const { initializeCrashCapture } = await loadSource(
    t,
    "src/main/telemetry/desktopCrashCapture.ts",
    {
      electron:
        "export const app={name:'LCode',setPath(){}};export const crashReporter={start(){}};",
      "@lcode/services/desktop-main": `export const getAppConfigDir=()=>${JSON.stringify(directory)};`,
      "./crashDumpAnnotations.js":
        "export const readCrashDumpAnnotationsFromFile=()=>({});export const summarizeCrashDumpAnnotations=()=>null;",
    },
  );
  const paths = initializeCrashCapture({ info() {}, warn() {}, error() {} }, true);
  assert.deepEqual((await readdir(paths.archiveDir)).sort(), ["today.dmp", "today.dmp.json"]);
  assert.deepEqual((await readdir(live)).sort(), ["today.dmp", "yesterday.dmp"]);
});
