import { lstat, open, realpath } from "node:fs/promises";
import { extname, relative, win32 } from "node:path";
import { PLUGIN_ICON_MAX_BYTES } from "@lcode/shared";
import { resolveInside } from "./helpers.js";

const DEFAULT_ICON_PATHS = ["icon.svg", "icon.png"];
const PNG_MAGIC = Buffer.from("89504e470d0a1a0a", "hex");
const SVG_ROOT =
  /^\s*(?:(?:<\?xml\s[^?]*\?>|<!--[\s\S]*?-->|<!DOCTYPE svg\s[^>]*>)\s*)*<svg(?=[\s/>])/u;

export async function readPluginPackageIcon(
  rootPath: string,
  iconPath?: string,
): Promise<string | undefined> {
  if (iconPath !== undefined) return readPluginIconFile(rootPath, iconPath);
  for (const defaultPath of DEFAULT_ICON_PATHS) {
    const icon = await readPluginIconFile(rootPath, defaultPath);
    if (icon) return icon;
  }
  return undefined;
}

export async function readPluginIconFile(
  rootPath: string,
  iconPath: string,
): Promise<string | undefined> {
  const path = iconPath.trim().replaceAll("\\", "/");
  const extension = extname(path).toLowerCase();
  if (extension !== ".png" && extension !== ".svg") return undefined;
  if (win32.isAbsolute(path) || /[:?#\p{Cc}]/u.test(path) || path.split("/").includes("..")) {
    return undefined;
  }

  const candidate = resolveInside(rootPath, path);
  if (!candidate) return undefined;
  try {
    const [root, file] = await Promise.all([realpath(rootPath), realpath(candidate)]);
    // 仅检查声明字符串会漏掉目录链接；用真实路径限制读取范围。
    if (!resolveInside(root, relative(root, file)) || !(await lstat(file)).isFile())
      return undefined;
    const handle = await open(file, "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size === 0 || stat.size > PLUGIN_ICON_MAX_BYTES) return undefined;
      const buffer = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await handle.read(buffer);
      if (bytesRead !== stat.size) return undefined;
      const bytes = buffer.subarray(0, bytesRead);
      if (extension === ".png" && bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
        return `data:image/png;base64,${bytes.toString("base64")}`;
      }
      if (extension === ".svg" && SVG_ROOT.test(bytes.toString("utf8"))) {
        return `data:image/svg+xml;base64,${bytes.toString("base64")}`;
      }
      return undefined;
    } finally {
      await handle.close();
    }
  } catch {
    // 图标是可选资源，缺失/不可读时由调用方继续回退。
    return undefined;
  }
}
