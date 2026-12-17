import { open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export async function readRelative(doc, ctx, relativePath) {
  if (
    !ctx.workspaceRoot ||
    !relativePath ||
    /[:\0]/u.test(relativePath) ||
    isAbsolute(relativePath)
  )
    return;
  // 根因：此前直接将 `realpath(path)` 与未做 `realpath` 的 `ctx.workspaceRoot` 比较，在 macOS `/var`→`/private/var`
  // 或 Linux 符号链接工作区下会误判越界并静默返回 undefined。
  // 修复依据：对 `ctx.workspaceRoot` 与目标文件同时做 `realpath` 归并后再校验边界。
  const root = await realpath(ctx.workspaceRoot).catch(() => ctx.workspaceRoot);
  function inside(base, path) {
    const name = relative(base, path);
    return name && !isAbsolute(name) && name !== ".." && !name.startsWith(".." + sep);
  }
  try {
    const path = resolve(dirname(fileURLToPath(doc.uri)), relativePath);
    const target = await realpath(path);
    if (!inside(root, target)) return;
    const uri = pathToFileURL(target).href;
    if (uri === doc.uri) return doc;
    const file = await open(target, "r");
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 512 * 1024) return;
      const text = await file.readFile("utf8");
      if (!text.includes("\0")) return { uri, text, version: 0 };
    } finally {
      await file.close();
    }
  } catch {
    return;
  }
}
