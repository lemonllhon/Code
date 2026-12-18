import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  downloadFullWithConcurrency,
  type RangeCapableFetch,
  type RangeCapableResponse,
} from "./parallelRangeDownloader.js";

function makeStream(buf: Buffer, parts = 2): ReadableStream<Uint8Array> {
  const step = Math.max(1, Math.ceil(buf.byteLength / parts));
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= buf.byteLength) {
        controller.close();
        return;
      }
      const next = Math.min(buf.byteLength, offset + step);
      controller.enqueue(buf.subarray(offset, next));
      offset = next;
    },
  });
}

function parseRangeHeader(header: string | undefined, total: number): [number, number] {
  const match = /^bytes=(\d+)-(\d+)$/u.exec(header ?? "");
  if (!match) return [0, total - 1];
  return [Number(match[1]), Number(match[2])];
}

test("downloadFullWithConcurrency switches to faster fallback mirror on slow link and verifies SHA-512", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-x06-mirror-"));
  try {
    const payload = Buffer.alloc(64 * 1024);
    for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31) & 0xff;
    const expectedSha512 = createHash("sha512").update(payload).digest("base64");

    const primaryUrl = "https://primary.example.test/app.exe";
    const mirrorUrl = "https://mirror.example.test/app.exe";
    const hits: string[] = [];
    let fakeNow = 10_000;

    const fetcher: RangeCapableFetch = async (url, init) => {
      hits.push(url);
      const [start, end] = parseRangeHeader(init?.headers?.Range, payload.byteLength);
      const slice = payload.subarray(start, end + 1);
      if (url === primaryUrl) {
        // 模拟主链路高延迟龟速（每次返回推进虚拟时钟 20s，触发 256 KiB 探针切换）
        fakeNow += 20_000;
      } else {
        fakeNow += 5;
      }
      const response: RangeCapableResponse = {
        ok: true,
        status: 206,
        statusText: "Partial Content",
        headers: new Headers({
          "content-range": `bytes ${start}-${end}/${payload.byteLength}`,
          "content-length": String(slice.byteLength),
        }),
        body: makeStream(slice, 2),
      };
      return response;
    };

    const progressValues: number[] = [];
    const destinationPath = join(dir, "app.exe");
    await downloadFullWithConcurrency({
      url: primaryUrl,
      fallbackUrls: [mirrorUrl],
      slowLinkOptions: {
        slowBytesPerSec: 100 * 1024,
        slowWindowMs: 15_000,
        probeBytes: 8 * 1024,
        now: () => fakeNow,
      },
      destinationPath,
      expectedSize: payload.byteLength,
      expectedSha512,
      fetcher,
      concurrency: 2,
      chunkBytes: 16 * 1024,
      minParallelBytes: 32 * 1024,
      onProgress: (p) => progressValues.push(p.transferred),
    });

    assert.ok(hits.includes(primaryUrl), "expected primary mirror to be attempted first");
    assert.ok(hits.includes(mirrorUrl), "expected slow-link probe to switch to fallback mirror");
    const saved = await readFile(destinationPath);
    assert.equal(Buffer.compare(saved, payload), 0);
    for (let i = 1; i < progressValues.length; i += 1) {
      assert.ok(progressValues[i]! >= progressValues[i - 1]!, "progress must remain monotonic");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("downloadFullWithConcurrency fails over to fallback mirror on 503 error", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-x06-failover-"));
  try {
    const payload = Buffer.from("verified-update-binary-payload-content".repeat(64));
    const expectedSha512 = createHash("sha512").update(payload).digest("base64");
    const primaryUrl = "https://primary.example.test/small.zip";
    const mirrorUrl = "https://mirror.example.test/small.zip";
    const attempted: string[] = [];

    const fetcher: RangeCapableFetch = async (url) => {
      attempted.push(url);
      if (url === primaryUrl) {
        return {
          ok: false,
          status: 503,
          statusText: "Service Unavailable",
          headers: new Headers(),
          body: null,
        };
      }
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: new Headers({ "content-length": String(payload.byteLength) }),
        body: makeStream(payload, 2),
      };
    };

    const dest = join(dir, "small.zip");
    await downloadFullWithConcurrency({
      url: primaryUrl,
      fallbackUrls: [mirrorUrl],
      destinationPath: dest,
      expectedSize: payload.byteLength,
      expectedSha512,
      fetcher,
      minParallelBytes: 1024 * 1024,
    });

    assert.deepEqual(attempted, [primaryUrl, mirrorUrl]);
    assert.equal(Buffer.compare(await readFile(dest), payload), 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
