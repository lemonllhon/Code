import { lstat, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, parse, resolve, sep } from "node:path";
import { isOutsideWorkspace, safeExternalRealpath } from "./lspMavenRuntime.js";

// 新仓库可能尚不存在。逐级检查已有目录，避免把悬空联接的 ENOENT 当成可创建的目录。
export async function resolveExternalMavenRepo(root: string, candidate: string) {
  if (!isAbsolute(candidate) || candidate.includes("${")) return undefined;
  if (process.platform === "win32" && !/^[a-z]:[\\/][^:*?"<>|]*$/iu.test(candidate))
    return undefined;
  try {
    if ((await realpath(root)) !== root || !(await stat(root)).isDirectory()) return undefined;
    const path = resolve(candidate);
    let dir = parse(path).root;
    if (!(await stat(dir)).isDirectory()) return undefined;
    const parts = path.slice(dir.length).split(sep);
    if (process.platform === "win32" && parts.some((p) => /[. ]$/u.test(p))) return undefined;
    for (const [i, part] of parts.entries()) {
      const next = join(dir, part);
      const entry = await lstat(next).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      if (!entry) {
        dir = join(dir, ...parts.slice(i));
        break;
      }
      const actual = await safeExternalRealpath(root, next);
      if (!actual || !(await stat(actual)).isDirectory()) return undefined;
      dir = actual;
    }
    return isOutsideWorkspace(root, dir) && isOutsideWorkspace(dir, root) ? dir : undefined;
  } catch {
    return undefined;
  }
}

/** 补充 macOS Homebrew 与 Linux 包装脚本 `/usr/bin/mvn` 对应的标准全局 Maven 配置路径。 */
export function posixFallbackMavenSettingsCandidates(): string[] {
  if (process.platform === "darwin") {
    return [
      "/opt/homebrew/opt/maven/libexec/conf/settings.xml",
      "/usr/local/opt/maven/libexec/conf/settings.xml",
    ];
  }
  if (process.platform === "linux") {
    return [
      "/usr/share/maven/conf/settings.xml",
      "/opt/maven/conf/settings.xml",
      "/etc/maven/settings.xml",
    ];
  }
  return [];
}
