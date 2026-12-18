import { readdirSync, readFileSync, statSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";

export interface ExtraPythonSource {
  readonly filePath: string;
  readonly text: string;
}

export interface PythonWorkspaceDiscovery {
  readonly files: readonly ExtraPythonSource[];
  readonly complete: boolean;
  readonly incompleteReason?: string;
}

const PY_SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".venv",
  "venv",
  "__pycache__",
  "dist",
  "build",
  "out",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  ".tox",
  ".lcode",
]);
const MAX_PY_FILES = 1000;
const MAX_PY_BYTES = 16 * 1024 * 1024;
const MAX_SINGLE_PY_BYTES = 1024 * 1024;

export function pyPathKey(filePath: string): string {
  const full = resolve(filePath);
  return process.platform === "win32" ? full.toLowerCase() : full;
}

export function isPySourceFile(name: string): boolean {
  return /\.pyi?$/iu.test(name);
}

/** 异步扫描工作区未编辑的 `.py`/`.pyi` 文件，供 `textPreview` 检查跨文件调用方关键字冲突。 */
export async function discoverPythonWorkspaceSources(
  workspaceRoot: string,
  excludedPaths: readonly string[],
  signal?: AbortSignal,
): Promise<PythonWorkspaceDiscovery> {
  const excluded = new Set(excludedPaths.map(pyPathKey));
  const files: ExtraPythonSource[] = [];
  let totalBytes = 0;
  let complete = true;
  let incompleteReason: string | undefined;

  const walk = async (dir: string): Promise<void> => {
    if (!complete) return;
    signal?.throwIfAborted();
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      complete = false;
      incompleteReason = "Failed to enumerate Python workspace files for rename verification.";
      return;
    }
    for (const entry of entries) {
      if (!complete) return;
      signal?.throwIfAborted();
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!PY_SKIP_DIRS.has(entry.name)) await walk(join(dir, entry.name));
        continue;
      }
      if (!entry.isFile() || !isPySourceFile(entry.name)) continue;
      const full = resolve(dir, entry.name);
      if (excluded.has(pyPathKey(full))) continue;
      if (files.length >= MAX_PY_FILES) {
        complete = false;
        incompleteReason = `Python rename verification exceeded ${MAX_PY_FILES}-file workspace budget.`;
        return;
      }
      try {
        const info = await stat(full);
        if (info.size > MAX_SINGLE_PY_BYTES || totalBytes + info.size > MAX_PY_BYTES) {
          complete = false;
          incompleteReason = "Python rename verification exceeded workspace size budget.";
          return;
        }
        const text = await readFile(full, "utf8");
        totalBytes += info.size;
        files.push({ filePath: full, text });
      } catch {
        complete = false;
        incompleteReason = `Failed to read Python file "${entry.name}" for rename verification.`;
        return;
      }
    }
  };

  await walk(resolve(workspaceRoot));
  return { files, complete, incompleteReason };
}

/** 同步回退扫描（供同步单元测试直接调用 `assertSafeRename` 且未预传工作区源码时使用）。 */
export function discoverPythonWorkspaceSourcesSync(
  workspaceRoot: string,
  excludedPaths: readonly string[],
): PythonWorkspaceDiscovery {
  const excluded = new Set(excludedPaths.map(pyPathKey));
  const files: ExtraPythonSource[] = [];
  let totalBytes = 0;
  let complete = true;
  let incompleteReason: string | undefined;

  const walk = (dir: string): void => {
    if (!complete) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      complete = false;
      incompleteReason = "Failed to enumerate Python workspace files for rename verification.";
      return;
    }
    for (const entry of entries) {
      if (!complete) return;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!PY_SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name));
        continue;
      }
      if (!entry.isFile() || !isPySourceFile(entry.name)) continue;
      const full = resolve(dir, entry.name);
      if (excluded.has(pyPathKey(full))) continue;
      if (files.length >= MAX_PY_FILES) {
        complete = false;
        incompleteReason = `Python rename verification exceeded ${MAX_PY_FILES}-file workspace budget.`;
        return;
      }
      try {
        const info = statSync(full);
        if (info.size > MAX_SINGLE_PY_BYTES || totalBytes + info.size > MAX_PY_BYTES) {
          complete = false;
          incompleteReason = "Python rename verification exceeded workspace size budget.";
          return;
        }
        const text = readFileSync(full, "utf8");
        totalBytes += info.size;
        files.push({ filePath: full, text });
      } catch {
        complete = false;
        incompleteReason = `Failed to read Python file "${entry.name}" for rename verification.`;
        return;
      }
    }
  };

  const rootDir = resolve(workspaceRoot);
  try {
    if (!statSync(rootDir).isDirectory()) return { files: [], complete: true };
  } catch (err) {
    // 内存态单元测试可能传入虚拟路径；根目录不存在时跳过磁盘扫描，真实存在目录上的枚举异常仍失败闭合。
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { files: [], complete: true };
    return {
      files: [],
      complete: false,
      incompleteReason: "Failed to access Python workspace root for rename verification.",
    };
  }
  walk(rootDir);
  return { files, complete, incompleteReason };
}

export function moduleNamesForPyFile(workspaceRoot: string, filePath: string): Set<string> {
  const out = new Set<string>();
  const rel = relative(resolve(workspaceRoot), resolve(filePath)).replaceAll("\\", "/");
  if (!rel || rel.startsWith("..")) return out;
  const noExt = rel.replace(/\.pyi?$/iu, "");
  const push = (raw: string) => {
    const clean = raw.replace(/\/__init__$/u, "").replace(/^\/+|\/+$/gu, "");
    if (clean) out.add(clean.replaceAll("/", "."));
  };
  push(noExt);
  if (noExt.startsWith("src/")) push(noExt.slice(4));
  const base = basename(noExt);
  if (base && base !== "__init__") out.add(base);
  return out;
}

export function pyImportTargetsFile(
  binding: { readonly module: string; readonly level: number },
  callerFile: string,
  defFile: string,
  workspaceRoot: string,
  extraModulePart?: string,
): boolean {
  const targetMod = extraModulePart
    ? binding.module
      ? `${binding.module}.${extraModulePart}`
      : extraModulePart
    : binding.module;
  if (binding.level > 0) {
    let baseDir = dirname(resolve(callerFile));
    for (let i = 1; i < binding.level; i++) baseDir = dirname(baseDir);
    const segs = targetMod ? targetMod.split(".") : [];
    const targetPrefix = join(baseDir, ...segs);
    const defKey = pyPathKey(defFile);
    return (
      defKey === pyPathKey(`${targetPrefix}.py`) ||
      defKey === pyPathKey(`${targetPrefix}.pyi`) ||
      defKey === pyPathKey(join(targetPrefix, "__init__.py")) ||
      defKey === pyPathKey(join(targetPrefix, "__init__.pyi"))
    );
  }
  if (!targetMod) return false;
  return moduleNamesForPyFile(workspaceRoot, defFile).has(targetMod);
}

export function collectPyReexportPackages(
  workspaceRoot: string,
  defFile: string,
  fnName: string,
  allFiles: readonly {
    filePath: string;
    unit: {
      readonly imports: ReadonlyArray<{
        readonly kind: "module" | "from" | "wildcard";
        readonly module: string;
        readonly level: number;
        readonly importedName?: string;
        readonly localName?: string;
      }>;
    };
  }[],
): Set<string> {
  const packages = new Set<string>();
  for (const entry of allFiles) {
    if (!/__init__\.pyi?$/iu.test(entry.filePath)) continue;
    const reexports = entry.unit.imports.some(
      (imp) =>
        (imp.kind === "from" &&
          (imp.importedName === fnName || imp.localName === fnName) &&
          pyImportTargetsFile(imp, entry.filePath, defFile, workspaceRoot)) ||
        (imp.kind === "wildcard" &&
          pyImportTargetsFile(imp, entry.filePath, defFile, workspaceRoot)),
    );
    if (reexports) {
      for (const mod of moduleNamesForPyFile(workspaceRoot, entry.filePath)) packages.add(mod);
    }
  }
  return packages;
}
