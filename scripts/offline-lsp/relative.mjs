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
  const root = ctx.workspaceRoot;
  function inside(path) {
    const name = relative(root, path);
    return name && !isAbsolute(name) && name !== ".." && !name.startsWith(".." + sep);
  }
  try {
    const path = resolve(dirname(fileURLToPath(doc.uri)), relativePath);
    if (!inside(path)) return;
    const target = await realpath(path);
    if (!inside(target)) return;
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
