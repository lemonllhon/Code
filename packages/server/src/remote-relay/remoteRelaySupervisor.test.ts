/* 自建远控网关守护父进程（startRelaySupervisor）exit(75) 热切换与损坏版本自动回滚回归测试。 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sha256Hex, startRelaySupervisor } from "./index.js";

const ACCESS_KEY = "supervisor-test-access-key-32-characters-min";

async function writeFakeReleaseDir(
  dir: string,
  version: string,
  scriptSource: string,
): Promise<string> {
  await mkdir(join(dir, "server"), { recursive: true });
  await mkdir(join(dir, "public"), { recursive: true });
  await writeFile(join(dir, "server", "relay-server.cjs"), scriptSource, "utf8");
  await writeFile(join(dir, "public", "index.html"), `<html>${version}</html>`, "utf8");
  const serverRuntimeSha256 = sha256Hex(scriptSource);
  await writeFile(
    join(dir, "bundle-meta.json"),
    JSON.stringify({
      schemaVersion: 1,
      version,
      proto: 1,
      serverRuntimeSha256,
      webAssetsSha256: sha256Hex(version),
    }),
    "utf8",
  );
  return serverRuntimeSha256;
}

test("守护父进程支持 exit(75) 毫秒级热切换，且新版本启动崩溃时自动回滚至稳定版本", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-relay-supervisor-"));

  const builtinDir = join(root, "builtin");
  const dataDir = join(root, "data");
  await mkdir(join(dataDir, "releases"), { recursive: true });

  // 1. 内置稳定版 1.0.0：启动后立即发送 relay:ready，收到 SIGUSR2（或通过文件触发）模拟 exit(75)
  const triggerFile = join(root, "trigger-reload");
  await writeFakeReleaseDir(
    builtinDir,
    "1.0.0",
    `
      const fs = require('node:fs');
      if (process.send) process.send({ type: 'relay:ready', version: '1.0.0' });
      const timer = setInterval(() => {
        if (fs.existsSync(${JSON.stringify(triggerFile)})) {
          fs.rmSync(${JSON.stringify(triggerFile)}, { force: true });
          clearInterval(timer);
          process.exit(75);
        }
      }, 25);
      process.on('SIGTERM', () => { clearInterval(timer); process.exit(0); });
    `,
  );

  // 2. 预置一个启动即崩溃的损坏更新版本 1.2.0 与一个正常的 1.1.0
  const v110Dir = join(dataDir, "releases", "v1.1.0");
  const v110Sha = await writeFakeReleaseDir(
    v110Dir,
    "1.1.0",
    `
      const fs = require('node:fs');
      if (process.send) process.send({ type: 'relay:ready', version: '1.1.0' });
      const timer = setInterval(() => {
        if (fs.existsSync(${JSON.stringify(triggerFile)})) {
          fs.rmSync(${JSON.stringify(triggerFile)}, { force: true });
          clearInterval(timer);
          process.exit(75);
        }
      }, 25);
      process.on('SIGTERM', () => { clearInterval(timer); process.exit(0); });
    `,
  );

  const v120BrokenDir = join(dataDir, "releases", "v1.2.0");
  const v120Sha = await writeFakeReleaseDir(
    v120BrokenDir,
    "1.2.0",
    `
      // 模拟损坏包在发送 relay:ready 前即异常崩溃退出
      process.exit(1);
    `,
  );

  const readyEvents: string[] = [];
  let notifyReady: (() => void) | null = null;
  const waitNextReady = () =>
    new Promise<void>((resolveReady) => {
      notifyReady = resolveReady;
    });

  let nextReadyPromise = waitNextReady();
  const supervisor = startRelaySupervisor({
    builtinDir,
    dataDir,
    env: { ...process.env, REMOTE_ACCESS_KEY: ACCESS_KEY },
    bootTimeoutMs: 2_000,
    onReady: ({ version }) => {
      readyEvents.push(version);
      const cb = notifyReady;
      notifyReady = null;
      cb?.();
    },
  });
  t.after(async () => {
    await supervisor.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  // 首次启动命中 builtin 1.0.0
  await nextReadyPromise;
  assert.deepEqual(readyEvents, ["1.0.0"]);

  // 写入 current.json 指向 1.1.0 并触发 exit(75) 热切换
  nextReadyPromise = waitNextReady();
  await writeFile(
    join(dataDir, "releases", "current.json"),
    JSON.stringify({
      version: "1.1.0",
      previousVersion: "1.0.0",
      serverRuntimeSha256: v110Sha,
      webAssetsSha256: sha256Hex("1.1.0"),
      updatedAt: Date.now(),
    }),
    "utf8",
  );
  await writeFile(triggerFile, "reload", "utf8");
  await nextReadyPromise;
  assert.deepEqual(readyEvents, ["1.0.0", "1.1.0"]);

  // 写入 current.json 指向损坏的 1.2.0（previousVersion: 1.1.0）并触发 exit(75)：
  // 1.2.0 启动崩溃后守护进程应自动回滚 current.json 至 1.1.0 并重新就绪！
  nextReadyPromise = waitNextReady();
  await writeFile(
    join(dataDir, "releases", "current.json"),
    JSON.stringify({
      version: "1.2.0",
      previousVersion: "1.1.0",
      serverRuntimeSha256: v120Sha,
      webAssetsSha256: sha256Hex("1.2.0"),
      updatedAt: Date.now(),
    }),
    "utf8",
  );
  await writeFile(triggerFile, "reload", "utf8");
  await nextReadyPromise;
  assert.deepEqual(readyEvents, ["1.0.0", "1.1.0", "1.1.0"]);

  await supervisor.stop();
});
