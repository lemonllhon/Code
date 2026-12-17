import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type * as Ts from "typescript";
import { projectVueScript } from "./rename-vue-sfc.js";
import { getCachedVolumeCaseSensitive, normalizeDarwinAliasPath } from "./uri-key.js";
export { loadTypeScript, loadTypeScriptRuntime } from "./rename-ts-runtime.js";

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

const TS_JS_VUE_EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".vue"];
const READONLY_VUE_SUFFIX = ".__lcode_vue_ro__.ts";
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

const cachedLibTexts = new Map<string, string | undefined>();
const cachedLibSourceFiles = new Map<string, Ts.SourceFile>();

export function isScriptPath(filePath: string): boolean {
  return /\.(?:[cm]?[jt]sx?|vue)$/iu.test(filePath);
}

export { projectVueScript };

export function extractReadonlyVueSource(virtualPath: string): string | undefined {
  return virtualPath.endsWith(READONLY_VUE_SUFFIX)
    ? virtualPath.slice(0, -READONLY_VUE_SUFFIX.length)
    : undefined;
}

// 根因：此前 `isWithinRoot` 对 POSIX 始终区分大小写且未归一 `/var`↔`/private/var`，而 `normalizePathKey` 依赖 `ts.sys.useCaseSensitiveFileNames`（取自 LCode.app 所在卷而非工作区卷），
// 在 macOS 默认不区分大小写 APFS 与外挂区分大小写 APFS 卷上均可能错判。
// 修复依据：优先采用针对工作区卷探测到的大小写敏感性，并统一应用到 `normalizePathKey` 与 `isWithinRoot`。
function resolveWorkspaceCaseSensitive(ts: typeof Ts, workspaceRoot?: string): boolean {
  if (process.platform === "win32") return false;
  if (workspaceRoot) return getCachedVolumeCaseSensitive(workspaceRoot);
  return ts.sys.useCaseSensitiveFileNames;
}

function normalizePathKey(ts: typeof Ts, filePath: string, caseSensitive?: boolean): string {
  const full = normalizeDarwinAliasPath(resolve(filePath));
  const sensitive = caseSensitive ?? resolveWorkspaceCaseSensitive(ts, full);
  return sensitive ? full : full.toLowerCase();
}

function isWithinRoot(
  workspaceRoot: string,
  candidate: string,
  caseSensitive = getCachedVolumeCaseSensitive(workspaceRoot),
): boolean {
  const root = normalizeDarwinAliasPath(resolve(workspaceRoot));
  const target = normalizeDarwinAliasPath(resolve(candidate));
  const rel = relative(
    caseSensitive ? root : root.toLowerCase(),
    caseSensitive ? target : target.toLowerCase(),
  );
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
 * 根因：此前 `readDirectory` 仅枚举 TS/JS 文件，未将未参与编辑的 `.vue` 子类脚本纳入工程类型图，导致父类改名漏检 Vue 子类覆盖。
 * 修复依据：结合工作区 `tsconfig/jsconfig` 与全深度 TS/JS/Vue 枚举收集工程图，未编辑 `.vue` 映射为只读虚拟脚本参与检查、不生成补丁。
 */
export function discoverWorkspaceProjectFiles(
  ts: typeof Ts,
  workspaceRoot: string,
  seedPaths: readonly string[],
  editedSourcePaths?: readonly string[],
): TsProjectDiscoveryResult {
  const caseSensitive = resolveWorkspaceCaseSensitive(ts, workspaceRoot);
  const { compilerOptions, configFiles } = readConfigOptionsAndFiles(ts, workspaceRoot, seedPaths);
  const editedKeys = new Set(
    (editedSourcePaths ?? []).map((p) => normalizePathKey(ts, p, caseSensitive)),
  );
  const seen = new Set<string>();
  const out: string[] = [];
  const pushFile = (filePath: string) => {
    const full = resolve(filePath);
    if (/\.vue$/iu.test(full)) {
      if (editedKeys.has(normalizePathKey(ts, full, caseSensitive))) return true;
      return pushFile(full + READONLY_VUE_SUFFIX);
    }
    const key = normalizePathKey(ts, full, caseSensitive);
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
    candidates = ts.sys.readDirectory(workspaceRoot, TS_JS_VUE_EXTS, EXCLUDED_DIRS);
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
  const caseSensitive = resolveWorkspaceCaseSensitive(ts, workspaceRoot);
  const norm = (p: string) => normalizePathKey(ts, p, caseSensitive);
  const overlayByKey = new Map<string, { fileName: string; text: string }>();
  for (const [fileName, text] of overlays) {
    overlayByKey.set(norm(fileName), { fileName: resolve(fileName), text });
  }
  const withinRoot = (candidate: string) => isWithinRoot(workspaceRoot, candidate, caseSensitive);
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

  const vueProjectedCache = new Map<string, { projected: string; jsx: boolean } | undefined>();
  const readProjectedVue = (
    virtualPath: string,
  ): { projected: string; jsx: boolean } | undefined => {
    const key = norm(virtualPath);
    if (vueProjectedCache.has(key)) return vueProjectedCache.get(key);
    const realVue = extractReadonlyVueSource(virtualPath);
    const raw = realVue ? readDiskBounded(realVue) : undefined;
    const hit = raw !== undefined ? projectVueScript(raw) : undefined;
    const entry = hit ? { projected: hit.projected, jsx: hit.jsx } : undefined;
    vueProjectedCache.set(key, entry);
    return entry;
  };

  const libLoaded = Boolean(resolvedLibDir);
  // 根因：此前通过源码关键词正则（Window/HTMLElement 等）推断是否加载 DOM 库，导致 `extends URL` 等合法改名被误拒且被注释左右。
  // 修复依据：沿用工程 tsconfig 的 lib/target 配置与 TS 编译器默认库规则，并缓存只读默认库 AST 兼顾性能。
  const options: Ts.CompilerOptions = {
    ...config?.compilerOptions,
    target: config?.compilerOptions?.target ?? ts.ScriptTarget.Latest,
    module: config?.compilerOptions?.module ?? ts.ModuleKind.ESNext,
    moduleResolution: config?.compilerOptions?.moduleResolution ?? ts.ModuleResolutionKind.Bundler,
    jsx: config?.compilerOptions?.jsx ?? ts.JsxEmit.Preserve,
    allowJs: true,
    strict: config?.compilerOptions?.strict ?? true,
    alwaysStrict: true,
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
    fileExists: (fileName) => {
      if (overlayByKey.has(norm(fileName)) || isDefaultLib(fileName)) return true;
      const realVue = extractReadonlyVueSource(fileName);
      if (realVue) return withinRoot(realVue) && ts.sys.fileExists(realVue);
      return withinRoot(fileName) && ts.sys.fileExists(fileName);
    },
    readFile: (fileName) => {
      const overlay = overlayByKey.get(norm(fileName));
      if (overlay) return overlay.text;
      if (extractReadonlyVueSource(fileName)) return readProjectedVue(fileName)?.projected;
      return readDiskBounded(fileName);
    },
    getSourceFile: (fileName, languageVersion) => {
      const hit = overlayByKey.get(norm(fileName));
      if (hit) return ts.createSourceFile(fileName, hit.text, languageVersion, true);
      if (isDefaultLib(fileName)) {
        const cacheKey = `${norm(fileName)}::${String(languageVersion)}`;
        const cached = cachedLibSourceFiles.get(cacheKey);
        if (cached) return cached;
        const text = readLibCached(fileName);
        if (text === undefined) return undefined;
        const sf = ts.createSourceFile(fileName, text, languageVersion, true);
        cachedLibSourceFiles.set(cacheKey, sf);
        return sf;
      }
      if (extractReadonlyVueSource(fileName)) {
        const projected = readProjectedVue(fileName);
        if (!projected) return undefined;
        return ts.createSourceFile(
          fileName,
          projected.projected,
          languageVersion,
          true,
          projected.jsx ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
        );
      }
      const text = readDiskBounded(fileName);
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
