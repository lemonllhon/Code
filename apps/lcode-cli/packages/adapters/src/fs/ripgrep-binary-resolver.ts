import { existsSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

let cachedBundledRipgrepPath: string | null | undefined;

function isExecutableFile(candidate: string | undefined): candidate is string {
  if (!candidate || !isAbsolute(candidate)) return false;
  try {
    return existsSync(candidate) && statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function discoverBundledRipgrepBinary(
  platform: NodeJS.Platform,
  processEnv: NodeJS.ProcessEnv,
): string | undefined {
  const exeName = platform === "win32" ? "rg.exe" : "rg";
  const serverRoot = processEnv.LCODE_SERVER_RUNTIME_ROOT?.trim();
  if (serverRoot && isAbsolute(serverRoot)) {
    const serverCandidate = join(serverRoot, "tools", "ripgrep", exeName);
    if (isExecutableFile(serverCandidate)) return serverCandidate;
  }

  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: unknown }).resourcesPath;
  if (typeof resourcesPath === "string" && isAbsolute(resourcesPath)) {
    const resourceCandidate = join(resourcesPath, "tools", "ripgrep", exeName);
    if (isExecutableFile(resourceCandidate)) return resourceCandidate;
  }

  try {
    const archKey = `${platform}-${process.arch}`;
    let cursor = dirname(fileURLToPath(import.meta.url));
    for (let depth = 0; depth < 9; depth += 1) {
      const bundledDirect = join(cursor, "bundled-tools", archKey, "ripgrep", exeName);
      if (isExecutableFile(bundledDirect)) return bundledDirect;
      const bundledDesktop = join(
        cursor,
        "packages",
        "desktop",
        "bundled-tools",
        archKey,
        "ripgrep",
        exeName,
      );
      if (isExecutableFile(bundledDesktop)) return bundledDesktop;

      const isTrustedRuntimeRoot =
        existsSync(join(cursor, "glm", "lcode.cjs")) ||
        existsSync(join(cursor, "agents", "glm", "lcode.cjs"));
      if (isTrustedRuntimeRoot) {
        const installedCandidate = join(cursor, "tools", "ripgrep", exeName);
        if (isExecutableFile(installedCandidate)) return installedCandidate;
      }

      const parent = resolve(cursor, "..");
      if (parent === cursor) break;
      cursor = parent;
    }
  } catch {
    // SEA virtualized import.meta.url or restricted fs -> rely on explicit env / resourcesPath.
  }

  return undefined;
}

/**
 * 原因：独立 CLI、工作流子运行时或未经过 Desktop Host 注入 `LCODE_RG_BINARY` 的进程在执行 Glob / Grep 时，
 * 会因 `LCODE_RG_BINARY` 缺席每次拉起 ~150ms 的受限 WASM Worker，未能利用安装包/开发仓已内置的原生 SIMD `rg`；
 * 修复依据：仅从显式 `LCODE_RG_BINARY` 或 LCode 自身受信安装哨兵目录解析原生 `rg`（绝不读取工作区或用户 PATH）。
 */
export function resolveTrustedRipgrepBinaryPath(
  processEnv: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (processEnv.LCODE_RG_BINARY !== undefined) {
    const explicit = processEnv.LCODE_RG_BINARY.trim();
    return isExecutableFile(explicit) ? explicit : undefined;
  }

  if (processEnv === process.env && platform === process.platform) {
    if (cachedBundledRipgrepPath === undefined) {
      cachedBundledRipgrepPath = discoverBundledRipgrepBinary(platform, processEnv) ?? null;
    }
    return cachedBundledRipgrepPath ?? undefined;
  }

  return discoverBundledRipgrepBinary(platform, processEnv);
}
