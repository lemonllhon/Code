import { existsSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface ResolveExecdBinaryOptions {
  execdBinaryPath?: string;
  platform?: NodeJS.Platform;
  processEnv?: NodeJS.ProcessEnv;
  allowDevRepoFallback?: boolean;
}

function isExecutableFile(candidate: string | undefined): candidate is string {
  if (!candidate || !isAbsolute(candidate)) return false;
  try {
    return existsSync(candidate) && statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function resolveTrustedRepoExecdBinary(platform: NodeJS.Platform): string | undefined {
  try {
    const exeName = platform === "win32" ? "lcode-execd.exe" : "lcode-execd";
    let cursor = dirname(fileURLToPath(import.meta.url));
    for (let depth = 0; depth < 9; depth += 1) {
      const releaseCandidate = join(
        cursor,
        "crates",
        "lcode-execd",
        "target",
        "release",
        exeName,
      );
      if (isExecutableFile(releaseCandidate)) return releaseCandidate;
      const bundledCandidate = join(
        cursor,
        "bundled-tools",
        `${platform}-${process.arch}`,
        "lcode-execd",
        exeName,
      );
      if (isExecutableFile(bundledCandidate)) return bundledCandidate;
      const isTrustedRuntimeRoot =
        existsSync(join(cursor, "glm", "lcode.cjs")) ||
        existsSync(join(cursor, "agents", "glm", "lcode.cjs"));
      if (isTrustedRuntimeRoot) {
        const installedToolCandidate = join(cursor, "tools", "lcode-execd", exeName);
        if (isExecutableFile(installedToolCandidate)) return installedToolCandidate;
      }
      const parent = resolve(cursor, "..");
      if (parent === cursor) break;
      cursor = parent;
    }
  } catch {
    // SEA virtualized import.meta.url or restricted fs -> rely solely on LCODE_EXECD_BINARY.
  }
  return undefined;
}

/**
 * 只接受宿主/SEA 注入的绝对路径或 LCode 自身安装目录内的受信二进制；
 * 绝不从用户工作区或 PATH 解析 lcode-execd。
 */
export function resolveExecdBinaryPath(
  options: ResolveExecdBinaryOptions = {},
): string | undefined {
  const processEnv = options.processEnv ?? process.env;
  const platform = options.platform ?? process.platform;

  const disabled = processEnv.LCODE_EXECD_DISABLED?.trim().toLowerCase();
  if (disabled === "1" || disabled === "true") {
    return undefined;
  }

  if (options.execdBinaryPath !== undefined) {
    const trimmed = options.execdBinaryPath.trim();
    return isExecutableFile(trimmed) ? trimmed : undefined;
  }

  if (processEnv.LCODE_EXECD_BINARY !== undefined) {
    const envPath = processEnv.LCODE_EXECD_BINARY.trim();
    if (envPath.length === 0) return undefined;
    return isExecutableFile(envPath) ? envPath : undefined;
  }

  if (options.allowDevRepoFallback !== false) {
    return resolveTrustedRepoExecdBinary(platform);
  }

  return undefined;
}
