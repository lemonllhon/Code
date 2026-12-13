import { existsSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const LEMON_SEAL_BINARY_ENV_VAR = "LCODE_LEMON_SEAL_BINARY" as const;

export interface ResolveLemonSealBinaryOptions {
  binaryPath?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  processEnv?: NodeJS.ProcessEnv;
}

function isRegularFile(candidate: string | undefined): candidate is string {
  if (!candidate || !isAbsolute(candidate)) return false;
  try {
    return existsSync(candidate) && statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function resolveTrustedTraversalBinary(
  platform: NodeJS.Platform,
  arch: string,
): string | undefined {
  const exeName = platform === "win32" ? "lcode-lemon-seal.exe" : "lcode-lemon-seal";
  const platformKey = `${platform}-${arch}`;

  const roots: string[] = [];
  try {
    roots.push(dirname(fileURLToPath(import.meta.url)));
  } catch {
    // SEA 虚拟路径下退回 process.argv[1] / execPath 所在目录
  }
  if (typeof process.argv[1] === "string" && isAbsolute(process.argv[1])) {
    roots.push(dirname(process.argv[1]));
  }

  for (const start of roots) {
    let cursor = start;
    for (let depth = 0; depth < 10; depth += 1) {
      const bundledDesktop = join(
        cursor,
        "packages",
        "desktop",
        "bundled-tools",
        platformKey,
        "lcode-lemon-seal",
        exeName,
      );
      if (isRegularFile(bundledDesktop)) return bundledDesktop;

      const bundledLocal = join(cursor, "bundled-tools", platformKey, "lcode-lemon-seal", exeName);
      if (isRegularFile(bundledLocal)) return bundledLocal;

      const installedTool = join(cursor, "tools", "lcode-lemon-seal", exeName);
      if (
        (existsSync(join(cursor, "agent", "lcode.cjs")) ||
          existsSync(join(cursor, "glm", "lcode.cjs")) ||
          existsSync(join(cursor, "agents", "glm", "lcode.cjs")) ||
          existsSync(join(cursor, "entry-http.js"))) &&
        isRegularFile(installedTool)
      ) {
        return installedTool;
      }

      const cargoRelease = join(cursor, "crates", "lcode-lemon-seal", "target", "release", exeName);
      if (isRegularFile(cargoRelease)) return cargoRelease;

      const parent = resolve(cursor, "..");
      if (parent === cursor) break;
      cursor = parent;
    }
  }
  return undefined;
}

/**
 * 仅从受信宿主资源目录、SEA 注入路径或仓库构建产物解析原生密封执行器；
 * 禁止从工作区相对路径或系统 PATH 查找。
 */
export function resolveLemonSealBinaryPath(
  options: ResolveLemonSealBinaryOptions = {},
): string | undefined {
  const env = options.processEnv ?? process.env;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const exeName = platform === "win32" ? "lcode-lemon-seal.exe" : "lcode-lemon-seal";

  if (options.binaryPath !== undefined) {
    const trimmed = options.binaryPath.trim();
    return isRegularFile(trimmed) ? trimmed : undefined;
  }

  const envBinary = env[LEMON_SEAL_BINARY_ENV_VAR]?.trim();
  if (envBinary) {
    return isRegularFile(envBinary) ? envBinary : undefined;
  }

  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (typeof resourcesPath === "string" && resourcesPath.trim()) {
    const packagedCandidate = join(resourcesPath, "tools", "lcode-lemon-seal", exeName);
    if (isRegularFile(packagedCandidate)) return packagedCandidate;
  }

  const serverRoot = env.LCODE_SERVER_RUNTIME_ROOT?.trim();
  if (serverRoot) {
    const serverCandidate = join(serverRoot, "tools", "lcode-lemon-seal", exeName);
    if (isRegularFile(serverCandidate)) return serverCandidate;
  }

  return resolveTrustedTraversalBinary(platform, arch);
}
