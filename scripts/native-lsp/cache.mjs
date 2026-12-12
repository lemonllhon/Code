import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

export async function sha256(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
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
