import { readFile } from "node:fs/promises";
import { atomicWritePrivateTextFile, withFileLock } from "@lcode/shared/node";

type JsonObject = Record<string, unknown>;

export async function readConfigDocument(path: string): Promise<JsonObject> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`无法解析配置文件 ${path}`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(`配置文件 ${path} 必须是 JSON 对象`);
  return value as JsonObject;
}

/** 三类同步入口都在文件锁内基于最新内容合并，避免失败或并发时覆盖其他设置。 */
export function updateConfigDocument(
  path: string,
  update: (current: JsonObject) => JsonObject | undefined | Promise<JsonObject | undefined>,
) {
  return withFileLock(path, async () => {
    const next = await update(await readConfigDocument(path));
    if (!next) return false;
    await atomicWritePrivateTextFile(path, JSON.stringify(next, null, 2) + "\n");
    return true;
  });
}
