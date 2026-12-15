import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CAPABILITY,
  ROOM,
  createWorkerContext,
  launchBrowser,
} from "./fixtures/mobile-pairing-browser.mjs";

async function startProductionFixture(t) {
  const { build, preview } = await import("vite");
  const tempRoot = await realpath(tmpdir());
  const prefix = "lcode-mobile-production-";
  const outDir = await mkdtemp(join(tempRoot, prefix));
  let server;
  let browser;
  t.after(async () => {
    await browser?.close();
    await server?.close();
    const ownedPath = await realpath(outDir);
    assert.equal(dirname(ownedPath), tempRoot);
    assert.ok(basename(ownedPath).startsWith(prefix));
    await rm(ownedPath, { recursive: true, force: true });
  });
  const config = {
    root: fileURLToPath(new URL("../", import.meta.url)),
    base: "./",
    logLevel: "error",
    // 保留依赖链接路径，复现安装目录和源码别名指向不同模块 ID 的发行环境。
    resolve: { preserveSymlinks: true },
    build: { outDir, sourcemap: false, reportCompressedSize: false },
  };
  await build(config);
  server = await preview({ ...config, preview: { host: "127.0.0.1", port: 0, proxy: {} } });
  browser = await launchBrowser();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  return { browser, outDir, url: `${origin}/p/${ROOM}` };
}

test("手机远控生产包：轻量配对首屏与国际化上下文共享", { timeout: 120_000 }, async (t) => {
  const { browser, outDir, url } = await startProductionFixture(t);
  await t.test("首屏 HTML 只预载轻量配对入口，不阻塞在完整工作区脚本", async () => {
    const html = await readFile(join(outDir, "index.html"), "utf8");
    const assetRefs = [...html.matchAll(/\.\/assets\/([^"']+)/gu)].map((match) => match[1]);
    assert.ok(
      assetRefs.length > 0 && assetRefs.length <= 12,
      `unexpected entry assets: ${assetRefs.length}`,
    );
    let totalBytes = 0;
    for (const file of assetRefs) {
      totalBytes += (await stat(join(outDir, "assets", file))).size;
    }
    assert.ok(
      totalBytes < 600 * 1024,
      `entry bundle should stay lightweight (<600KB), got ${Math.round(totalBytes / 1024)}KB`,
    );
  });
  for (const width of [390, 1280]) {
    await t.test(`${width}px：首次配对及已授权重开均进入本地化工作区`, async () => {
      const { context, worker } = await createWorkerContext(browser, { width, height: 844 });
      try {
        for (const entry of [`${url}#c=${CAPABILITY}`, url]) {
          const page = await context.newPage();
          const welcome = page.getByText("欢迎来到 LCode", { exact: true });
          const crash = page.getByRole("alert").filter({ hasText: "应用界面出了点问题" });
          await page.goto(entry);
          await welcome.or(crash).waitFor({ timeout: 20_000 });
          assert.equal(await crash.count(), 0, (await crash.allTextContents()).join("\n"));
          assert.equal(await welcome.isVisible(), true);
          await page.close();
        }
        assert.equal(worker.pairCalls, 1);
        assert.equal(worker.dataCalls, 2);
      } finally {
        await context.close();
      }
    });
  }
});
