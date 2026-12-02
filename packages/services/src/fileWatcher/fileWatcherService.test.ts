import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createFileWatcherService, isIgnoredRecursiveWatchChange } from "./fileWatcherService.js";

test("递归监听忽略 node_modules 与 .git 内部噪音路径，同时保留普通文件与核心 Git 状态文件", () => {
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo", "node_modules\\pkg\\index.js"), true);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo", "apps\\web\\node_modules\\a.js"), true);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo", ".git\\index.lock"), true);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo", ".git\\objects\\ab\\1234"), true);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo", ".git\\logs\\HEAD"), true);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo\\.git", "index.lock"), true);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo\\.git", "objects\\pack\\tmp"), true);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo\\.git", "logs\\refs\\heads\\main"), true);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo", ".e2e-artifacts\\shot.png"), true);
  assert.equal(
    isIgnoredRecursiveWatchChange("E:\\repo", "packages\\desktop\\.iced-host\\a.js"),
    true,
  );
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo", ".turbo\\cache\\entry"), true);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo", "apps\\web\\.vite\\deps\\chunk.js"), true);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo", "pkg\\__pycache__\\mod.pyc"), true);

  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo", "src\\index.ts"), false);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo", "dist\\index.js"), false);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo", ".git\\HEAD"), false);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo", ".git\\index"), false);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo\\.git", "HEAD"), false);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo\\.git", "refs\\heads\\main"), false);
  assert.equal(isIgnoredRecursiveWatchChange("E:\\repo", null), false);
});

test("真实文件持续写入时 watcher 在批次结束前发出事件，释放后停止广播", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-live-watch-"));
  const service = createFileWatcherService();
  t.after(async () => {
    service.disposeAll();
    await rm(dir, { recursive: true, force: true });
  });
  const { id } = await service.watch({ path: dir });
  let writing = true;
  let duringBatch = 0;
  let events = 0;
  const off = service.onDynamicChange(id)(() => {
    events++;
    if (writing) duringBatch++;
  });
  const start = Date.now();
  while (Date.now() - start < 1_200) {
    await writeFile(join(dir, "a.txt"), String(Date.now()));
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  writing = false;
  assert.ok(duringBatch > 0, "continuous writes must not postpone every event until quiet");
  off.dispose();
  await service.unwatch({ id });
  const before = events;
  await writeFile(join(dir, "a.txt"), "after unwatch");
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(events, before);
});
