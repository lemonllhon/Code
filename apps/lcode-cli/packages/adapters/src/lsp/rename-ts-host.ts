import { createRequire } from "node:module";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type * as Ts from "typescript";

export interface RenamedSpan {
  beforeStart: number;
  beforeEnd: number;
  afterStart: number;
  afterEnd: number;
}

export interface RenamedFileSnapshot {
  filePath: string;
  before: string;
  after: string;
  spans: readonly RenamedSpan[];
}

let cachedTs: typeof Ts | null | undefined;

export function loadTypeScript(typescriptPath?: string): typeof Ts | null {
  if (cachedTs !== undefined && (cachedTs !== null || !typescriptPath)) return cachedTs;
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
    }
    if (
      loaded &&
      typeof loaded === "object" &&
      "createProgram" in loaded &&
      typeof loaded.createProgram === "function"
    ) {
      cachedTs = loaded as typeof Ts;
      return cachedTs;
    }
  }
  cachedTs = null;
  return null;
}

export function isScriptPath(filePath: string): boolean {
  return /\.(?:[cm]?[jt]sx?|vue)$/iu.test(filePath);
}

/**
 * 将 Vue SFC 非 `<script>` 区域按 UTF-16 码元逐单元替换为空格（保留 `\r` 与 `\n`），严格保持脚本块 UTF-16 偏移一致。
 * 根因：此前使用 `/[^\n]/gu` 按 Unicode 码点替换，会将脚本前的 Emoji（`😀`）或扩展汉字（`𠮷`）等 2 码元代理对压成 1 个空格，导致后续脚本偏移左移并漏检遮蔽。
 * 修复依据：关闭 `u` 标志按 16 位 UTF-16 码元一对一替换，并支持引号属性内的 `>`（如 `generic="T extends Box<number>"`）。
 */
export function projectVueScript(text: string): {
  projected: string;
  ranges: Array<{ start: number; end: number }>;
  jsx: boolean;
} {
  const ranges: Array<{ start: number; end: number }> = [];
  let jsx = false;
  const tagPattern = /<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/script>/gi;
  for (const match of text.matchAll(tagPattern)) {
    const attrs = match[1] ?? "";
    if (!/\bsrc\s*=/iu.test(attrs)) {
      if (/\blang\s*=\s*["']?[jt]sx\b/iu.test(attrs)) jsx = true;
      const openTagLength = 7 + attrs.length + 1;
      const bodyStart = match.index + openTagLength;
      const bodyEnd = bodyStart + (match[2]?.length ?? 0);
      ranges.push({ start: bodyStart, end: bodyEnd });
    }
  }
  let cursor = 0;
  let projected = "";
  for (const range of ranges) {
    projected += text.slice(cursor, range.start).replace(/[^\r\n]/g, " ");
    projected += text.slice(range.start, range.end);
    cursor = range.end;
  }
  projected += text.slice(cursor).replace(/[^\r\n]/g, " ");
  return { projected, ranges, jsx };
}

export function discoverWorkspaceClassFiles(
  ts: typeof Ts,
  workspaceRoot: string,
  seedPaths: readonly string[],
): string[] {
  if (!ts.sys.readDirectory) return [...seedPaths];
  const seen = new Set(
    seedPaths.map((p) =>
      ts.sys.useCaseSensitiveFileNames ? resolve(p) : resolve(p).toLowerCase(),
    ),
  );
  const out = [...seedPaths];
  let candidates: string[] = [];
  try {
    candidates = ts.sys.readDirectory(
      workspaceRoot,
      [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
      ["node_modules", ".git", "dist", "build", "out", "coverage", ".turbo", ".next"],
      undefined,
      4,
    );
  } catch (readDirError) {
    // 工作区目录不可枚举时退回已编辑文件集合，不中断当前重命名预检。
    void readDirError;
  }
  for (const file of candidates) {
    if (out.length >= seedPaths.length + 24) break;
    const full = resolve(file);
    const key = ts.sys.useCaseSensitiveFileNames ? full : full.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(full);
  }
  return out;
}

export function mapAfterOffsetToBefore(afterOffset: number, spans: readonly RenamedSpan[]): number {
  let delta = 0;
  for (const span of spans) {
    if (afterOffset < span.afterStart) break;
    if (afterOffset < span.afterEnd) return -1;
    delta += span.afterEnd - span.afterStart - (span.beforeEnd - span.beforeStart);
  }
  return afterOffset - delta;
}

export function createBoundedProgram(
  ts: typeof Ts,
  workspaceRoot: string,
  overlays: ReadonlyMap<string, string>,
  rootNames: readonly string[],
): Ts.Program {
  const norm = (p: string) =>
    ts.sys.useCaseSensitiveFileNames ? resolve(p) : resolve(p).toLowerCase();
  const overlayByKey = new Map<string, { fileName: string; text: string }>();
  for (const [fileName, text] of overlays) {
    overlayByKey.set(norm(fileName), { fileName: resolve(fileName), text });
  }
  const withinRoot = (candidate: string) => {
    const rel = relative(workspaceRoot, resolve(candidate));
    return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
  };
  let diskReads = 0;
  let diskBytes = 0;
  const diskCache = new Map<string, string | undefined>();
  const readDiskBounded = (fileName: string): string | undefined => {
    const key = norm(fileName);
    if (diskCache.has(key)) return diskCache.get(key);
    if (!withinRoot(fileName) || diskReads >= 48 || diskBytes >= 2 * 1024 * 1024) {
      diskCache.set(key, undefined);
      return undefined;
    }
    const content = ts.sys.readFile(fileName);
    if (content === undefined || content.length > 512 * 1024) {
      diskCache.set(key, undefined);
      return undefined;
    }
    diskReads++;
    diskBytes += content.length;
    diskCache.set(key, content);
    return content;
  };
  const options: Ts.CompilerOptions = {
    target: ts.ScriptTarget.Latest,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    allowJs: true,
    strict: true,
    alwaysStrict: true,
    noLib: true,
    noEmit: true,
    skipLibCheck: true,
    skipDefaultLibCheck: true,
  };
  const baseHost = ts.createCompilerHost(options, true);
  const host: Ts.CompilerHost = {
    ...baseHost,
    getCurrentDirectory: () => workspaceRoot,
    fileExists: (fileName) =>
      overlayByKey.has(norm(fileName)) || (withinRoot(fileName) && ts.sys.fileExists(fileName)),
    readFile: (fileName) => overlayByKey.get(norm(fileName))?.text ?? readDiskBounded(fileName),
    getSourceFile: (fileName, languageVersion) => {
      const hit = overlayByKey.get(norm(fileName));
      const text = hit ? hit.text : readDiskBounded(fileName);
      if (text === undefined) return undefined;
      return ts.createSourceFile(fileName, text, languageVersion, true);
    },
  };
  return ts.createProgram(rootNames, options, host);
}
