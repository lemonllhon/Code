import type { LspServer } from "@lcode/shared";

export interface InstalledLspServer extends LspServer {
  auxiliary?: "tailwind";
  slotId?: string;
  inferredExtensions?: Record<string, string>;
  watchedExtensions?: readonly string[];
  tsserverPath?: string;
  typescriptPath?: string;
  reuse?: boolean;
  /** 复用槽位的文件变更同步策略：支持 didChangeWatchedFiles 热同步或保守失效重建。 */
  watchMode?: "didChangeWatchedFiles" | "invalidate";
  /** 该语言专属的构建/缓存忽略目录（与通用 VCS/依赖忽略目录合并），不用于忽略未声明语言中的同名源码目录。 */
  watchIgnoredDirs?: readonly string[];
  /** 锚定到工程根的多段相对忽略前缀（如 clangd 的 `.cache/clangd`），避免宽泛单段名误伤 `.cache/compile_commands.json` 等文件。 */
  watchIgnoredPaths?: readonly string[];
  /** 为真时额外捕获 node_modules 内的类型声明（.d.ts/.d.mts/.d.cts）与 package.json 变更并触发整槽失效。 */
  watchNodeModulesTypes?: boolean;
  /** 为真时按 Composer 根/清单位置区分 vendor 依赖目录（触发失效）与普通业务目录如 src/vendor/（正常热同步）。 */
  watchComposerVendorTypes?: boolean;
  /** 文件集合增删（如 MSBuild 静态求值的 <Compile Include>）必须失效重建而非仅发热同步通知。 */
  invalidateOnStructureChange?: boolean;
  /** 离线隔离或异步后台索引导致跨文件图谱天然不完备时，将对应操作显式标为 partial + workspace_incomplete。 */
  workspaceIncompleteOps?: "cross_file" | "all";
  basedpyright?: boolean;
  initializationOptions?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  environment?: Record<string, string>;
  /** serverRoot 是连接工程根；sourceRoot 是读取源码时已校验的规范工作区根。 */
  prepare?: (
    serverRoot: string,
    sourceRoot?: string,
    scope?: { workspaceIdentity?: string | undefined; remoteSessionId?: string | undefined },
  ) => Promise<{
    args: string[];
    cwd?: string;
    workspaceFolderRoot?: string;
    workspaceIncomplete?: boolean;
    environment?: Record<string, string>;
    initializationOptions?: Record<string, unknown>;
    settings?: Record<string, unknown>;
    cleanup: () => Promise<void>;
  }>;
  /** 内置 Rust 服务从目标机工具链发现的绝对路径，不接受项目参数。 */
  cargoPath?: string;
  rustcPath?: string;
  waitForRust?: boolean;
  /** 启用 Eclipse JDT LS 的 language/status (ServiceReady) 工程导入与索引就绪屏障。 */
  waitForJava?: boolean;
  /** 仅限内置且经实测验证 didClose 不产生幽灵推送、publishDiagnostics 省略 version 的服务（如 JDT LS）。 */
  allowUnversionedPushDiagnostics?: boolean;
  heavy?: boolean;
  projectRootMode?: "rust" | "go" | "clangd" | "java";
}

export function sectionSettings(settings: InstalledLspServer["settings"], section: unknown) {
  if (!settings) return null;
  if (section == null || section === "") return settings;
  if (typeof section !== "string") return null;
  let value: unknown = settings;
  for (const key of section.split(".")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return null;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

const INHERITED_ENV = [
  "PATH",
  "SystemRoot",
  "WINDIR",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TEMP",
  "TMP",
  "TMPDIR",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "VIRTUAL_ENV",
  "CONDA_PREFIX",
  "SDKROOT",
  "DEVELOPER_DIR",
  "PUB_CACHE",
  "FLUTTER_ROOT",
  "DART_SDK",
  "GOPATH",
  "GOMODCACHE",
  "GOCACHE",
  "GOROOT",
  "CARGO_HOME",
  "RUSTUP_HOME",
] as const;

export function childEnvironment(server: InstalledLspServer): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of INHERITED_ENV) {
    if (process.env[key]) env[key] = process.env[key];
  }
  // 桌面 Agent 的 execPath 指向 Electron；缺少 Node 模式会让随包服务启动成桌面应用。
  if (server.command === process.execPath && process.versions.electron)
    env.ELECTRON_RUN_AS_NODE = "1";
  // 离线查询不能触发 Go 工具链或 Cargo 拉取缺失依赖。
  return {
    ...env,
    ...server.environment,
    GOPROXY: "off",
    GONOPROXY: "none",
    GOVCS: "*:off",
    GOSUMDB: "off",
    GOTOOLCHAIN: "local",
    CARGO_NET_OFFLINE: "true",
  };
}
