import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type * as Ts from "typescript";

let cachedTs: { ts: typeof Ts; libDir?: string } | null | undefined;

function resolveTsLibDir(base: string, isExplicitPath: boolean): string | undefined {
  let entryPath = isExplicitPath ? base : undefined;
  if (!entryPath) {
    try {
      entryPath = createRequire(base).resolve("typescript");
    } catch (resolveError) {
      // 当前探测基准无法解析 typescript 包入口时留空由后续候选回退。
      void resolveError;
      return undefined;
    }
  }
  const dir = dirname(entryPath);
  return existsSync(join(dir, "lib.es5.d.ts")) ? dir : undefined;
}

export function loadTypeScriptRuntime(
  typescriptPath?: string,
): { ts: typeof Ts; libDir?: string } | null {
  if (
    cachedTs !== undefined &&
    (cachedTs !== null || !typescriptPath) &&
    (!typescriptPath || cachedTs?.libDir)
  ) {
    return cachedTs;
  }
  const bases = [
    ...(typescriptPath && isAbsolute(typescriptPath) ? [typescriptPath] : []),
    ...(process.argv[1] && isAbsolute(process.argv[1]) ? [process.argv[1]] : []),
    resolve(process.cwd(), "package.json"),
  ];
  for (const base of bases) {
    let loaded: unknown;
    try {
      loaded = createRequire(base)(base === typescriptPath ? base : "typescript");
    } catch (loadError) {
      // 当前候选路径缺少随包或工作区 TypeScript 运行时时安全回退到下一候选入口。
      void loadError;
      loaded = undefined;
    }
    if (
      loaded &&
      typeof loaded === "object" &&
      "createProgram" in loaded &&
      typeof loaded.createProgram === "function"
    ) {
      cachedTs = {
        ts: loaded as typeof Ts,
        libDir: resolveTsLibDir(base, base === typescriptPath),
      };
      return cachedTs;
    }
  }
  cachedTs = null;
  return null;
}

export function loadTypeScript(typescriptPath?: string): typeof Ts | null {
  return loadTypeScriptRuntime(typescriptPath)?.ts ?? null;
}
