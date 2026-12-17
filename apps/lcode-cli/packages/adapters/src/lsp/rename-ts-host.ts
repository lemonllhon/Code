import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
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

export interface TsProjectDiscoveryResult {
  rootNames: string[];
  compilerOptions?: Ts.CompilerOptions;
  complete: boolean;
  incompleteReason?: string;
}

export interface BoundedProgramResult {
  program: Ts.Program;
  incomplete: boolean;
  incompleteReason?: string;
  libLoaded: boolean;
}

const TS_JS_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const EXCLUDED_DIRS = [
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "coverage",
  ".turbo",
  ".next",
];
const MAX_DISCOVERY_FILES = 1000;
const MAX_DISK_READS = 1000;
const MAX_DISK_BYTES = 16 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 1024 * 1024;

let cachedTs: { ts: typeof Ts; libDir?: string } | null | undefined;
const cachedLibTexts = new Map<string, string | undefined>();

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

export function isScriptPath(filePath: string): boolean {
  return /\.(?:[cm]?[jt]sx?|vue)$/iu.test(filePath);
}

export { projectVueScript } from "./rename-vue.js";

function normalizePathKey(ts: typeof Ts, filePath: string): string {
  const full = resolve(filePath);
  return ts.sys.useCaseSensitiveFileNames ? full : full.toLowerCase();
}

function isWithinRoot(workspaceRoot: string, candidate: string): boolean {
  const rel = relative(workspaceRoot, resolve(candidate));
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

function readConfigOptionsAndFiles(
  ts: typeof Ts,
  workspaceRoot: string,
  seedPaths: readonly string[],
): { compilerOptions?: Ts.CompilerOptions; configFiles: string[] } {
  if (!ts.findConfigFile || !ts.readConfigFile || !ts.parseJsonConfigFileContent) {
    return { configFiles: [] };
  }
  const visitedConfigs = new Set<string>();
  let primaryOptions: Ts.CompilerOptions | undefined;
  const configFiles: string[] = [];

  for (const seed of [...seedPaths, workspaceRoot]) {
    const startDir = ts.sys.directoryExists?.(seed) ? seed : dirname(resolve(seed));
    const configPath =
      ts.findConfigFile(startDir, ts.sys.fileExists, "tsconfig.json") ??
      ts.findConfigFile(startDir, ts.sys.fileExists, "jsconfig.json");
    if (!configPath || !isWithinRoot(workspaceRoot, configPath)) continue;
    const key = normalizePathKey(ts, configPath);
    if (visitedConfigs.has(key)) continue;
    visitedConfigs.add(key);

    const readRes = ts.readConfigFile(configPath, ts.sys.readFile);
    if (readRes.error || !readRes.config) continue;
    const parsed = ts.parseJsonConfigFileContent(readRes.config, ts.sys, dirname(configPath));
    if (!primaryOptions) primaryOptions = parsed.options;
    for (const fileName of parsed.fileNames) {
      if (isWithinRoot(workspaceRoot, fileName)) configFiles.push(resolve(fileName));
    }
  }
  return { compilerOptions: primaryOptions, configFiles };
}

/**
 * 根因：此前 `readDirectory` 限制深度 4 且超过 `seedPaths + 24` 即截断候选文件，并且截断后仍安静放行继承碰撞检查。
 * 修复依据：结合工作区 `tsconfig/jsconfig` 与全深度工程文件枚举收集类/接口图，显式返回完整性标志与原因以便调用方 fail-closed。
 */
export function discoverWorkspaceProjectFiles(
  ts: typeof Ts,
  workspaceRoot: string,
  seedPaths: readonly string[],
): TsProjectDiscoveryResult {
  const { compilerOptions, configFiles } = readConfigOptionsAndFiles(ts, workspaceRoot, seedPaths);
  const seen = new Set<string>();
  const out: string[] = [];
  const pushFile = (filePath: string) => {
    const full = resolve(filePath);
    const key = normalizePathKey(ts, full);
    if (seen.has(key)) return true;
    if (out.length >= MAX_DISCOVERY_FILES) return false;
    seen.add(key);
    out.push(full);
    return true;
  };
  for (const seed of seedPaths) pushFile(seed);

  let complete = true;
  let incompleteReason: string | undefined;
  for (const cfgFile of configFiles) {
    if (!pushFile(cfgFile)) {
      complete = false;
      incompleteReason = `Workspace exceeds rename verification file budget (${MAX_DISCOVERY_FILES} files).`;
      break;
    }
  }

  if (!ts.sys.readDirectory) {
    return {
      rootNames: out,
      compilerOptions,
      complete: false,
      incompleteReason: "TypeScript host cannot enumerate workspace directory.",
    };
  }

  let candidates: string[] = [];
  try {
    candidates = ts.sys.readDirectory(workspaceRoot, TS_JS_EXTS, EXCLUDED_DIRS);
  } catch (readDirError) {
    // 目录枚举失败时不能证明其余工程文件无继承冲突，记录不完整状态供成员/导出改名失败闭合。
    void readDirError;
    return {
      rootNames: out,
      compilerOptions,
      complete: false,
      incompleteReason: "Workspace directory enumeration failed during rename verification.",
    };
  }

  for (const file of candidates) {
    if (!pushFile(file)) {
      complete = false;
      incompleteReason = `Workspace exceeds rename verification file budget (${MAX_DISCOVERY_FILES} files).`;
      break;
    }
  }

  return { rootNames: out, compilerOptions, complete, incompleteReason };
}

export function discoverWorkspaceClassFiles(
  ts: typeof Ts,
  workspaceRoot: string,
  seedPaths: readonly string[],
): string[] {
  return discoverWorkspaceProjectFiles(ts, workspaceRoot, seedPaths).rootNames;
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
  config?: { compilerOptions?: Ts.CompilerOptions; libDir?: string },
): BoundedProgramResult {
  const norm = (p: string) => normalizePathKey(ts, p);
  const overlayByKey = new Map<string, { fileName: string; text: string }>();
  for (const [fileName, text] of overlays) {
    overlayByKey.set(norm(fileName), { fileName: resolve(fileName), text });
  }
  const withinRoot = (candidate: string) => isWithinRoot(workspaceRoot, candidate);
  const resolvedLibDir = config?.libDir ? resolve(config.libDir) : undefined;
  const isDefaultLib = (fileName: string) =>
    Boolean(
      resolvedLibDir &&
      norm(dirname(fileName)) === norm(resolvedLibDir) &&
      /^lib(?:\.[^.]+)*\.d\.ts$/iu.test(basename(fileName)),
    );

  const readLibCached = (fileName: string): string | undefined => {
    const key = norm(fileName);
    if (cachedLibTexts.has(key)) return cachedLibTexts.get(key);
    const content = ts.sys.readFile(fileName);
    cachedLibTexts.set(key, content);
    return content;
  };

  let diskReads = 0;
  let diskBytes = 0;
  let diskIncomplete = false;
  let diskReason: string | undefined;
  const diskCache = new Map<string, string | undefined>();
  const readDiskBounded = (fileName: string): string | undefined => {
    if (isDefaultLib(fileName)) return readLibCached(fileName);
    const key = norm(fileName);
    if (diskCache.has(key)) return diskCache.get(key);
    if (!withinRoot(fileName)) {
      diskCache.set(key, undefined);
      return undefined;
    }
    const existsOnDisk = ts.sys.fileExists(fileName);
    if (existsOnDisk && (diskReads >= MAX_DISK_READS || diskBytes >= MAX_DISK_BYTES)) {
      diskIncomplete = true;
      diskReason = "Workspace rename verification reached disk read or byte budget.";
      diskCache.set(key, undefined);
      return undefined;
    }
    const content = existsOnDisk ? ts.sys.readFile(fileName) : undefined;
    if (content === undefined) {
      if (existsOnDisk) {
        diskIncomplete = true;
        diskReason = `Failed to read workspace file during rename verification: ${fileName}`;
      }
      diskCache.set(key, undefined);
      return undefined;
    }
    if (content.length > MAX_SINGLE_FILE_BYTES) {
      diskIncomplete = true;
      diskReason = `Workspace file exceeds rename verification size limit: ${fileName}`;
      diskCache.set(key, undefined);
      return undefined;
    }
    diskReads++;
    diskBytes += content.length;
    diskCache.set(key, content);
    return content;
  };

  const libLoaded = Boolean(resolvedLibDir);
  const needsDomLib = Array.from(overlays.values()).some((text) =>
    /\b(?:HTMLElement|SVGElement|Element|EventTarget|Document|Window)\b/u.test(text),
  );
  const defaultLibs =
    libLoaded &&
    !config?.compilerOptions?.lib &&
    !needsDomLib &&
    existsSync(join(resolvedLibDir!, "lib.esnext.d.ts"))
      ? ["lib.esnext.d.ts"]
      : config?.compilerOptions?.lib;
  const options: Ts.CompilerOptions = {
    ...config?.compilerOptions,
    lib: defaultLibs,
    target: config?.compilerOptions?.target ?? ts.ScriptTarget.Latest,
    module: config?.compilerOptions?.module ?? ts.ModuleKind.ESNext,
    moduleResolution: config?.compilerOptions?.moduleResolution ?? ts.ModuleResolutionKind.Bundler,
    jsx: config?.compilerOptions?.jsx ?? ts.JsxEmit.Preserve,
    allowJs: true,
    strict: config?.compilerOptions?.strict ?? true,
    alwaysStrict: true,
    // 根因：固定 `noLib: true` 会屏蔽 Array/Error/Object 等内建基类类型，放行改变 pop()/toString() 多态行为的重命名。
    noLib: !libLoaded,
    noEmit: true,
    skipLibCheck: true,
    skipDefaultLibCheck: true,
  };
  const baseHost = ts.createCompilerHost(options, true);
  const host: Ts.CompilerHost = {
    ...baseHost,
    getCurrentDirectory: () => workspaceRoot,
    getDefaultLibLocation: () => resolvedLibDir ?? baseHost.getDefaultLibLocation?.() ?? "",
    getDefaultLibFileName: (opts) =>
      resolvedLibDir
        ? join(resolvedLibDir, ts.getDefaultLibFileName(opts))
        : baseHost.getDefaultLibFileName(opts),
    fileExists: (fileName) =>
      overlayByKey.has(norm(fileName)) ||
      isDefaultLib(fileName) ||
      (withinRoot(fileName) && ts.sys.fileExists(fileName)),
    readFile: (fileName) => overlayByKey.get(norm(fileName))?.text ?? readDiskBounded(fileName),
    getSourceFile: (fileName, languageVersion) => {
      const hit = overlayByKey.get(norm(fileName));
      const text = hit ? hit.text : readDiskBounded(fileName);
      if (text === undefined) return undefined;
      return ts.createSourceFile(fileName, text, languageVersion, true);
    },
  };
  const program = ts.createProgram(rootNames, options, host);
  return {
    program,
    incomplete: diskIncomplete,
    incompleteReason: diskReason,
    libLoaded,
  };
}
