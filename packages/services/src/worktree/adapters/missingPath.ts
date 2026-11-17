import { realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

/** 用户手动移除资源后，沿真实祖先规范化原路径；不重建目录，也不把别名变成另一把锁。 */
export async function canonicalMissingPath(path: string): Promise<string> {
  let directory = resolve(path);
  const tail: string[] = [];
  while (true) {
    try {
      return join(await realpath(directory), ...tail);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(directory) === directory)
        throw error;
      tail.unshift(basename(directory));
      directory = dirname(directory);
    }
  }
}
