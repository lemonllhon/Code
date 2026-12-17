import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deflateRawSync, gzipSync } from "node:zlib";
import { CancellationToken } from "electron-updater";
import { OperationKind } from "electron-updater/out/differentialDownloader/downloadPlanBuilder.js";
import {
  installAutoUpdaterDownloadAccelerator,
  type AcceleratableAutoUpdater,
} from "./electronUpdaterAccelerator.js";
import {
  downloadDifferentialWithConcurrency,
  downloadFullWithConcurrency,
  type RangeCapableFetch,
} from "./parallelRangeDownloader.js";
import { buildOptimizedDifferentialSchedule } from "./parallelRangePlan.js";

function sha512(buf: Uint8Array): string {
  return createHash("sha512").update(buf).digest("base64");
}

function parseRangeHeader(headerValue: string | undefined): { start: number; end: number } | null {
  if (!headerValue) return null;
  const match = /^bytes=(\d+)-(\d+)$/u.exec(headerValue);
  if (!match) return null;
  return { start: Number(match[1]), end: Number(match[2]) };
}

test("差量调度器合并 <=64KiB 微小旧块间隔并将超大连续区间切分为并行子分片", () => {
  const schedule = buildOptimizedDifferentialSchedule(
    [
      { kind: OperationKind.COPY, start: 0, end: 10_000 },
      { kind: OperationKind.DOWNLOAD, start: 10_000, end: 50_000 },
      // 32 KiB 微小旧块间隔 -> 被合并吸收进连续 Range，消除一次跨境 HTTP 往返
      { kind: OperationKind.COPY, start: 100_000, end: 132_768 },
      { kind: OperationKind.DOWNLOAD, start: 82_768, end: 180_000 },
      // 128 KiB 大间隔 (> 64 KiB) -> 保留为独立本地拷贝，不浪费带宽
      { kind: OperationKind.COPY, start: 200_000, end: 331_072 },
      // 300 KiB 连续下载，按 100 KiB 切分为 3 个并行子分片
      { kind: OperationKind.DOWNLOAD, start: 311_072, end: 611_072 },
    ],
    {
      maxCoalesceGapBytes: 64 * 1024,
      maxCoalescedSpanBytes: 2 * 1024 * 1024,
      rangeChunkBytes: 100_000,
    },
  );

  assert.equal(schedule.rawDownloadRangeCount, 3);
  assert.equal(schedule.coalescedRangeCount, 2);
  assert.equal(schedule.totalOutputBytes, 611_072);
  assert.deepEqual(schedule.copyTasks, [
    { oldStart: 0, length: 10_000, destOffset: 0 },
    { oldStart: 200_000, length: 131_072, destOffset: 180_000 },
  ]);
  assert.deepEqual(schedule.downloadTasks, [
    { rangeStart: 10_000, rangeEndExclusive: 110_000, destOffset: 10_000 },
    { rangeStart: 110_000, rangeEndExclusive: 180_000, destOffset: 110_000 },
    { rangeStart: 311_072, rangeEndExclusive: 411_072, destOffset: 311_072 },
    { rangeStart: 411_072, rangeEndExclusive: 511_072, destOffset: 411_072 },
    { rangeStart: 511_072, rangeEndExclusive: 611_072, destOffset: 511_072 },
  ]);
  assert.equal(schedule.totalDownloadBytes, 170_000 + 300_000);
});

test("差量 6 路并发屏障：乱序随机偏移落盘、单分片瞬态重试且进度严格单调不回退", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-parallel-delta-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const segBytes = 16 * 1024;
  const oldBlocks = Array.from({ length: 10 }, (_, idx) => Buffer.alloc(segBytes, idx + 1));
  const newBlocks = oldBlocks.map((buf, idx) =>
    idx === 0 || idx === 9 ? buf : Buffer.alloc(segBytes, 100 + idx),
  );
  const oldPayload = Buffer.concat(oldBlocks);
  const newPayload = Buffer.concat(newBlocks);
  const oldFilePath = join(dir, "old.exe");
  const destinationPath = join(dir, "new.exe");
  await writeFile(oldFilePath, oldPayload);

  const schedule = buildOptimizedDifferentialSchedule(
    [
      { kind: OperationKind.COPY, start: 0, end: segBytes },
      { kind: OperationKind.DOWNLOAD, start: segBytes, end: 9 * segBytes },
      { kind: OperationKind.COPY, start: 9 * segBytes, end: 10 * segBytes },
    ],
    { rangeChunkBytes: segBytes },
  );
  assert.equal(schedule.downloadTasks.length, 8);

  let activeInFlight = 0;
  let maxObservedInFlight = 0;
  let barrierEntered = 0;
  let releaseSixWayBarrier!: () => void;
  const sixWayBarrier = new Promise<void>((resolve) => {
    releaseSixWayBarrier = resolve;
  });
  let injectedMidStreamDrop = false;
  let injected503 = false;

  const fetcher: RangeCapableFetch = async (_url, { headers }) => {
    const parsed = parseRangeHeader(headers?.Range);
    assert.ok(parsed, "must include Range header");
    activeInFlight += 1;
    maxObservedInFlight = Math.max(maxObservedInFlight, activeInFlight);
    if (barrierEntered < 6) {
      barrierEntered += 1;
      if (barrierEntered === 6) {
        releaseSixWayBarrier();
      }
      await sixWayBarrier;
    }

    try {
      if (parsed.start === 2 * segBytes && !injected503) {
        injected503 = true;
        return new Response("upstream busy", { status: 503 });
      }
      const slice = newPayload.subarray(parsed.start, parsed.end + 1);
      if (parsed.start === 3 * segBytes && !injectedMidStreamDrop) {
        injectedMidStreamDrop = true;
        const body = (async function* () {
          yield slice.subarray(0, 4096);
          throw new Error("net::ERR_CONNECTION_RESET");
        })();
        return {
          ok: true,
          status: 206,
          statusText: "Partial Content",
          headers: new Headers({
            "content-range": `bytes ${parsed.start}-${parsed.end}/${newPayload.byteLength}`,
          }),
          body,
        };
      }
      return new Response(new Uint8Array(slice), {
        status: 206,
        headers: {
          "content-range": `bytes ${parsed.start}-${parsed.end}/${newPayload.byteLength}`,
        },
      });
    } finally {
      activeInFlight -= 1;
    }
  };

  const transferredHistory: number[] = [];
  const writtenPath = await downloadDifferentialWithConcurrency({
    url: "https://code.lemon.vin/api/v1/releases/download/v6.6.26/LCode-6.6.26-win-x64.exe",
    oldFilePath,
    destinationPath,
    expectedSize: newPayload.byteLength,
    expectedSha512: sha512(newPayload),
    schedule,
    fetcher,
    concurrency: 6,
    onProgress: (p) => transferredHistory.push(p.transferred),
  });

  assert.equal(writtenPath, destinationPath);
  assert.equal(maxObservedInFlight, 6, "6 条 Range 连接必须真实并发在途");
  assert.equal(injected503, true);
  assert.equal(injectedMidStreamDrop, true);
  assert.deepEqual(await readFile(destinationPath), newPayload);
  assert.deepEqual((await readdir(dir)).sort(), ["new.exe", "old.exe"]);
  assert.equal(transferredHistory[0], 0);
  assert.equal(transferredHistory.at(-1), schedule.totalDownloadBytes);
  for (let i = 1; i < transferredHistory.length; i += 1) {
    assert.ok(
      transferredHistory[i]! >= transferredHistory[i - 1]!,
      `进度不得倒退: ${transferredHistory[i - 1]} -> ${transferredHistory[i]}`,
    );
  }
});

test("整包多路并发 Range：首块 206 探测并发起速、200 整包零浪费回退与取消清理", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-parallel-full-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const chunkBytes = 64 * 1024;
  const payload = Buffer.alloc(chunkBytes * 6);
  for (let i = 0; i < payload.byteLength; i += 1) payload[i] = (i * 31) & 0xff;
  const digest = sha512(payload);

  // 1. 支持 206 的源：首块 206 响应后其余 5 块立即并发拉取
  let active = 0;
  let maxActive = 0;
  let burstCount = 0;
  let releaseBurst!: () => void;
  const burstBarrier = new Promise<void>((resolve) => {
    releaseBurst = resolve;
  });

  const dest206 = join(dir, "full-206.dmg");
  await downloadFullWithConcurrency({
    url: "https://code.lemon.vin/full-206.dmg",
    destinationPath: dest206,
    expectedSize: payload.byteLength,
    expectedSha512: digest,
    chunkBytes,
    minParallelBytes: chunkBytes * 2,
    concurrency: 6,
    fetcher: async (_url, { headers }) => {
      const range = parseRangeHeader(headers?.Range);
      assert.ok(range);
      if (range.start > 0) {
        active += 1;
        maxActive = Math.max(maxActive, active);
        burstCount += 1;
        if (burstCount === 5) releaseBurst();
        await burstBarrier;
        active -= 1;
      }
      const slice = payload.subarray(range.start, range.end + 1);
      return new Response(new Uint8Array(slice), {
        status: 206,
        headers: { "content-range": `bytes ${range.start}-${range.end}/${payload.byteLength}` },
      });
    },
  });
  assert.equal(maxActive, 5);
  assert.deepEqual(await readFile(dest206), payload);

  // 2. 忽略 Range 直接返回 200 整包的源：仅发起 1 次请求直接流式落盘
  let calls200 = 0;
  const dest200 = join(dir, "full-200.deb");
  await downloadFullWithConcurrency({
    url: "https://code.lemon.vin/full-200.deb",
    destinationPath: dest200,
    expectedSize: payload.byteLength,
    expectedSha512: digest,
    chunkBytes,
    minParallelBytes: chunkBytes * 2,
    concurrency: 6,
    fetcher: async () => {
      calls200 += 1;
      return new Response(new Uint8Array(payload), { status: 200 });
    },
  });
  assert.equal(calls200, 1);
  assert.deepEqual(await readFile(dest200), payload);

  // 3. 并发下载中途取消：立即终止所有连接且不遗留 .partial 临时文件
  const cancelDir = join(dir, "cancel-case");
  const abortController = new AbortController();
  await assert.rejects(
    downloadFullWithConcurrency({
      url: "https://code.lemon.vin/cancel.exe",
      destinationPath: join(cancelDir, "cancel.exe"),
      expectedSize: payload.byteLength,
      expectedSha512: digest,
      chunkBytes,
      minParallelBytes: chunkBytes * 2,
      concurrency: 6,
      signal: abortController.signal,
      fetcher: async (_url, { headers }) => {
        const range = parseRangeHeader(headers?.Range)!;
        if (range.start > 0) {
          abortController.abort();
        }
        const slice = payload.subarray(range.start, range.end + 1);
        return new Response(new Uint8Array(slice), {
          status: 206,
          headers: { "content-range": `bytes ${range.start}-${range.end}/${payload.byteLength}` },
        });
      },
    }),
    /cancelled/u,
  );
  assert.deepEqual(await readdir(cancelDir), []);
});

test("electron-updater 加速器同时覆盖 Windows NSIS 差量与 Linux AppImage 嵌入尾块差量", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-updater-accel-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const blockA = Buffer.alloc(16 * 1024, 0x11);
  const blockB = Buffer.alloc(16 * 1024, 0x22);
  const blockC = Buffer.alloc(16 * 1024, 0x33);
  const blockD = Buffer.alloc(16 * 1024, 0x44);
  const oldBody = Buffer.concat([blockA, blockB, blockC]);
  const newBody = Buffer.concat([blockA, blockD, blockC]);
  const makeMap = (blocks: Buffer[]) => ({
    version: "2",
    files: [
      {
        name: "file",
        offset: 0,
        sizes: blocks.map((b) => b.byteLength),
        checksums: blocks.map(sha512),
      },
    ],
  });

  // 构造带尾部嵌入 blockmap 的 Linux AppImage 基线与目标文件
  const encodeAppImage = (body: Buffer, blocks: Buffer[]) => {
    const deflated = deflateRawSync(Buffer.from(JSON.stringify(makeMap(blocks))));
    const lenBuf = Buffer.allocUnsafe(4);
    lenBuf.writeUInt32BE(deflated.byteLength, 0);
    return {
      full: Buffer.concat([body, deflated, lenBuf]),
      blockMapSize: deflated.byteLength,
    };
  };
  const oldAppImage = encodeAppImage(oldBody, [blockA, blockB, blockC]);
  const newAppImage = encodeAppImage(newBody, [blockA, blockD, blockC]);

  const cacheDir = join(dir, "win-cache");
  await mkdir(join(cacheDir, "pending"), { recursive: true });
  await writeFile(join(cacheDir, "installer.exe"), oldBody);
  const oldAppImagePath = join(dir, "old.AppImage");
  await writeFile(oldAppImagePath, oldAppImage.full);

  const emitter = new EventEmitter();
  const progressEvents: unknown[] = [];
  emitter.on("download-progress", (p) => progressEvents.push(p));

  const fakeUpdater: AcceleratableAutoUpdater = Object.assign(emitter, {
    httpExecutor: {
      download: async () => {
        throw new Error("should not call fallback download");
      },
    },
    downloadedUpdateHelper: { cacheDir },
    app: { version: "6.6.20" },
    differentialDownloadInstaller: async () => true,
    downloadDifferential: async () => true,
  });

  const fetcher: RangeCapableFetch = async (url, { headers }) => {
    if (url.endsWith("new.exe.blockmap")) {
      return new Response(
        new Uint8Array(gzipSync(JSON.stringify(makeMap([blockA, blockD, blockC])))),
      );
    }
    if (url.endsWith("old.exe.blockmap")) {
      return new Response(
        new Uint8Array(gzipSync(JSON.stringify(makeMap([blockA, blockB, blockC])))),
      );
    }
    const range = parseRangeHeader(headers?.Range);
    assert.ok(range);
    const source = url.endsWith(".AppImage") ? newAppImage.full : newBody;
    return new Response(new Uint8Array(source.subarray(range.start, range.end + 1)), {
      status: 206,
      headers: { "content-range": `bytes ${range.start}-${range.end}/${source.byteLength}` },
    });
  };

  installAutoUpdaterDownloadAccelerator(fakeUpdater, {
    getFetcher: () => fetcher,
    getExpectedArtifact: () => null,
    getInstalledVersion: () => "6.6.20",
    logger: { info() {}, warn() {}, error() {} },
  });

  const winOut = join(cacheDir, "pending", "temp-new.exe");
  const winFallback = await fakeUpdater.differentialDownloadInstaller!(
    {
      url: new URL("https://code.lemon.vin/new.exe"),
      info: { size: newBody.byteLength, sha512: sha512(newBody) },
    },
    {
      updateInfoAndProvider: {
        info: { version: "6.6.26" },
        provider: {
          getBlockMapFiles: async () => [
            new URL("https://code.lemon.vin/old.exe.blockmap"),
            new URL("https://code.lemon.vin/new.exe.blockmap"),
          ],
        },
      },
      cancellationToken: new CancellationToken(),
    },
    winOut,
    { getBlockMapFiles: async () => [new URL("https://a.invalid"), new URL("https://b.invalid")] },
    "installer.exe",
  );
  assert.equal(winFallback, false);
  assert.deepEqual(await readFile(winOut), newBody);

  const linuxOut = join(dir, "new.AppImage");
  const linuxFallback = await fakeUpdater.downloadDifferential!(
    {
      url: new URL("https://code.lemon.vin/new.AppImage"),
      info: {
        size: newAppImage.full.byteLength,
        sha512: sha512(newAppImage.full),
        blockMapSize: newAppImage.blockMapSize,
      },
    },
    oldAppImagePath,
    linuxOut,
    { getBlockMapFiles: async () => [new URL("https://a.invalid"), new URL("https://b.invalid")] },
    {
      updateInfoAndProvider: {
        info: { version: "6.6.26" },
        provider: {
          getBlockMapFiles: async () => [
            new URL("https://a.invalid"),
            new URL("https://b.invalid"),
          ],
        },
      },
      cancellationToken: new CancellationToken(),
    },
  );
  assert.equal(linuxFallback, false);
  assert.deepEqual(await readFile(linuxOut), newAppImage.full);
  assert.ok(progressEvents.length >= 2);
});
