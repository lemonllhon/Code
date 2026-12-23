import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

export async function sha256(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

// 冷缓存时逐份请求 GitHub Raw 会因 429 中断整个构建。许可原文随仓库分发，
// 打包与发行清单共用校验逻辑，写入校验过的同一份字节，避免换行转换。
const readRepositoryFile = (file) => readFile(join(import.meta.dirname, "../..", file));
export async function readNativeNotice({ source, digest }, readInput = readRepositoryFile) {
  const file = `third-party/upstream/${digest}.txt`;
  const bytes = await readInput(file);
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== digest) {
    throw new Error(
      `SHA-256 mismatch for ${source} at ${file}: expected ${digest}, received ${actual}`,
    );
  }
  return bytes;
}

export async function cachedFile(cache, { source, digest }, offline) {
  const path = join(cache, digest);
  async function verify(file) {
    const actual = await sha256(file);
    if (actual !== digest) {
      throw new Error(
        `SHA-256 mismatch for ${source}: expected ${digest}, received ${actual}. Remove ${path} and retry.`,
      );
    }
  }
  try {
    await verify(path);
    return path;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (offline) throw new Error(`Offline cache missing ${source}; supply ${path}`);
  await mkdir(cache, { recursive: true });
  const temp = `${path}.${randomUUID()}.partial`;
  try {
    const response = await fetch(source, { signal: AbortSignal.timeout(30 * 60_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await pipeline(response.body, createWriteStream(temp, { flags: "wx" }));
    await verify(temp);
    await rename(temp, path);
    return path;
  } catch (cause) {
    throw new Error(`Cannot cache ${source} at ${path}: ${cause.message}`, { cause });
  } finally {
    await rm(temp, { force: true });
  }
}
