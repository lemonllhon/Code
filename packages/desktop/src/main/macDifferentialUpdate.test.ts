import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { downloadMacUpdateArtifact } from "./macDifferentialUpdate.js";

const block = (byte: number) => Buffer.alloc(8192, byte);
const oldBlocks = [block(1), block(2), block(3)] as const;
const newBlocks = [oldBlocks[0], block(4), oldBlocks[2]] as const;
const target = Buffer.concat(newBlocks);
const fileName = "LCode-4.0.0-mac-arm64.dmg";
const sha512 = (bytes: Buffer) => createHash("sha512").update(bytes).digest("base64");
const artifact = {
  fileName,
  url: `https://example.invalid/api/v1/releases/download/v4.0.0/${fileName}`,
  size: target.length,
  sha512: sha512(target),
  hasExternalBlockMap: true as const,
};

function map(blocks: readonly Buffer[]) {
  return gzipSync(
    JSON.stringify({
      version: "2",
      files: [
        {
          name: "file",
          offset: 0,
          sizes: blocks.map((b) => b.length),
          checksums: blocks.map(sha512),
        },
      ],
    }),
  );
}

for (const mode of [
  "delta",
  "no-range",
  "corrupt-range",
  "missing-map",
  "missing-base",
  "cancel",
]) {
  test(`DMG 更新使用同一目标校验与下载回退 (${mode})`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-mac-delta-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const current = join(root, "mac-1.2.3");
    await mkdir(current);
    if (mode !== "missing-base") {
      await writeFile(join(current, "LCode-1.2.3-mac-arm64.dmg"), Buffer.concat(oldBlocks));
    }
    const abort = new AbortController();
    const requests: string[] = [];
    const result = downloadMacUpdateArtifact({
      artifact,
      directory: join(root, "mac-4.0.0"),
      installedVersion: "1.2.3",
      targetVersion: "4.0.0",
      signal: abort.signal,
      onDifferentialFailure() {},
      fetcher: async (url, { headers }) => {
        const path = new URL(url).pathname;
        const range = new Headers(headers).get("range");
        requests.push(path + (range ? ` ${range}` : ""));
        if (path.endsWith(".blockmap")) {
          if (mode === "missing-map") return new Response(null, { status: 404 });
          return new Response(new Uint8Array(map(path.includes("1.2.3") ? oldBlocks : newBlocks)));
        }
        if (range && mode !== "no-range") {
          assert.equal(range, "bytes=8192-16383");
          if (mode === "cancel") abort.abort();
          return new Response(new Uint8Array(mode === "corrupt-range" ? block(5) : newBlocks[1]), {
            status: 206,
            headers: { "Content-Range": `bytes 8192-16383/${target.length}` },
          });
        }
        return new Response(new Uint8Array(target));
      },
    });
    if (mode === "cancel") await assert.rejects(result, /cancelled/u);
    else assert.deepEqual(await readFile(await result), target);
    const targetPath = new URL(artifact.url).pathname;
    const fullDownloads = requests.filter((r) => r === targetPath).length;
    assert.equal(fullDownloads, mode === "delta" || mode === "cancel" ? 0 : 1);
    if (mode === "delta") {
      assert.deepEqual(requests, [
        "/api/v1/releases/download/v1.2.3/LCode-1.2.3-mac-arm64.dmg.blockmap",
        `${targetPath}.blockmap`,
        `${targetPath} bytes=8192-16383`,
      ]);
    }
    if (mode === "missing-base") assert.deepEqual(requests, [targetPath]);
  });
}
