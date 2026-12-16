import { constants, realpathSync } from "node:fs";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { isSea } from "node:sea";
import { z } from "zod";
import type { LspConnectionObserver, LspLifecycleObserver, LspManager } from "@lcode/contracts";
import {
  lspDisabledServersSchema,
  lspManagedIdSchema,
  lspServerSchema,
  lspStatusSchema,
  redactLspDiagnosticText,
} from "@lcode/shared";
import { getDefaultConfigPath, resolvePath } from "../config/file-config.adapter.js";
import { createLspManager, type InstalledLspServer } from "./index.js";
import { createLiveLsp, type LiveUserLsp } from "./live.js";
import { findTool, nativeServers } from "./native.js";
import { probeOptionalServers } from "./optional.js";
import { vueServer } from "./vue.js";
import { supportsRecursiveWatch } from "./workspace-watcher.js";

const settingsSchema = z.strictObject({
  enabled: z.boolean(),
  trustedRoots: z.array(z.string().refine(isAbsolute)).max(512),
  disabledServers: lspDisabledServersSchema.optional(),
  servers: z.array(lspServerSchema).max(64).optional(),
});
export interface UserLspManager extends LspManager {
  extensionsFor(root: string): string[];
}

async function isFile(path: string, executable = false) {
  if (!isAbsolute(path)) return false;
  try {
    if (executable) await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function isInstalled(server: InstalledLspServer) {
  if (!Object.keys(server.extensions).length || !(await isFile(server.command, true))) return false;
  if (process.platform === "win32" && !/\.exe$/i.test(server.command)) return false;
  if (/^node(?:\.exe)?$/i.test(basename(server.command)) || server.command === process.execPath) {
    if (!server.args[0] || !(await isFile(server.args[0]))) return false;
  }
  return !server.tsserverPath || (await isFile(server.tsserverPath));
}

export async function bundledServers(env: NodeJS.ProcessEnv): Promise<InstalledLspServer[]> {
  if (isSea()) return [];
  // ESM 适配器与 CLI 分包，CJS 构建则直接从入口目录加载资源。
  const dist = import.meta.dirname ? resolve(import.meta.dirname, "../../../cli/dist") : __dirname;
  const root = join(dist, "packages", "language-servers");
  const [native, vue] = await Promise.all([nativeServers(root, env), vueServer(root)]);
  const tsExtensions = {
    ".ts": "typescript",
    ".mts": "typescript",
    ".cts": "typescript",
    ".js": "javascript",
    ".mjs": "javascript",
    ".cjs": "javascript",
  };
  const reactExtensions = {
    ".tsx": "typescriptreact",
    ".jsx": "javascriptreact",
  };
  // React 与 TypeScript / JavaScript 保持独立开关，同时共用同一 tsserver 实例槽与零配置推断范围；
  // 启用 watchNodeModulesTypes 确保第三方依赖类型（.d.ts / package.json / 包源码入口 / 整包替换）更新后失效重建。
  const canWatch = supportsRecursiveWatch();
  const tsServerBase = {
    slotId: "tsserver",
    command: process.execPath,
    args: [join(root, "typescript-language-server", "lib", "cli.mjs"), "--stdio"],
    tsserverPath: join(root, "typescript", "lib", "tsserver.js"),
    inferredExtensions: { ...tsExtensions, ...reactExtensions },
    watchNodeModulesTypes: true,
    reuse: canWatch,
    ...(canWatch ? { watchMode: "didChangeWatchedFiles" as const } : {}),
  };
  const offline: Record<string, Record<string, string>> = {
    json: { ".json": "json", ".jsonc": "jsonc" },
    css: { ".css": "css", ".scss": "scss", ".less": "less" },
    toml: { ".toml": "toml" },
    markdown: { ".md": "markdown", ".markdown": "markdown" },
    bash: { ".sh": "shellscript", ".bash": "shellscript" },
    tailwind: { ".css": "css", ".vue": "vue", ".html": "html", ...reactExtensions },
  };
  const candidates: InstalledLspServer[] = [
    ...Object.entries(offline).map(
      ([id, extensions]): InstalledLspServer => ({
        id,
        extensions,
        command: process.execPath,
        args: [join(root, id, "lib", "server.cjs"), "--stdio"],
        // 根因：随包 CSS 服务构建 Vue 样式反向索引时会读取组件相对导入的 node_modules 类型文件（.d.ts/.ts），
        // 此前未启用 watchNodeModulesTypes 导致 fs.watch 与 notifyFilesChanged 均按通用忽略目录过滤了依赖类型更新。
        // 修复依据：与 TypeScript / React / Vue 对齐启用 watchNodeModulesTypes，依赖类型变化即触发槽位失效重建索引。
        ...(id === "css"
          ? { watchedExtensions: [".vue", ".ts"], watchNodeModulesTypes: true }
          : {}),
        ...(id === "tailwind"
          ? { auxiliary: "tailwind" as const, workspaceIncompleteOps: "all" as const }
          : {}),
        reuse: canWatch,
        ...(canWatch ? { watchMode: "didChangeWatchedFiles" as const } : {}),
      }),
    ),
    {
      id: "typescript",
      ...tsServerBase,
      extensions: tsExtensions,
    },
    {
      id: "react",
      ...tsServerBase,
      extensions: reactExtensions,
    },
    {
      id: "basedpyright",
      basedpyright: true,
      // 实测 basedpyright@1.40.2 在 didClose(file) 后会将已关闭文件从跨文件引用索引中剔除，
      // 且快速连续 didClose/didOpen 同文件可能跳过 publishDiagnostics 导致等待超时；
      // 仅对可校验快照保留打开文档，复查使用 didChange，其余走单次进程。
      reuse: canWatch,
      ...(canWatch ? { watchMode: "invalidate" as const } : {}),
      command: process.execPath,
      args: [join(root, "basedpyright", "langserver.index.js"), "--stdio"],
      extensions: { ".py": "python", ".pyi": "python" },
      // 仅忽略虚拟环境目录；__pycache__ 下若存在被显式导入的 .py/.pyi 源文件需保留监视与失效通知（.pyc 本身不在 watchedExtensions 中）。
      watchIgnoredDirs: [".venv", "venv"],
    },
    {
      id: "yaml",
      command: process.execPath,
      args: [join(root, "yaml", "lib", "server.cjs"), "--stdio"],
      extensions: { ".yaml": "yaml", ".yml": "yaml" },
      reuse: canWatch,
      ...(canWatch ? { watchMode: "didChangeWatchedFiles" as const } : {}),
    },
    {
      id: "xml",
      command: process.execPath,
      args: [join(root, "xml", "lib", "server.cjs"), "--stdio"],
      extensions: {
        ".xml": "xml",
        ".xsd": "xml",
        ".xsl": "xml",
        ".xslt": "xml",
        ".pom": "xml",
      },
      reuse: canWatch,
      ...(canWatch ? { watchMode: "didChangeWatchedFiles" as const } : {}),
    },
    ...native,
    ...(vue ? [vue] : []),
  ];
  const installed = await Promise.all(candidates.map(isInstalled));
  return candidates.filter((_, i) => installed[i]);
}

async function defaultServers(env: NodeJS.ProcessEnv, mode: "load" | "status") {
  const packs = resolve(getDefaultConfigPath(env), "../..", "language-servers");
  const [bundled, optional] = await Promise.all([
    bundledServers(env),
    probeOptionalServers(packs, env, mode),
  ]);
  return {
    servers: [...bundled, ...optional.servers],
    optional: optional.status,
  };
}

const key = (path: string) =>
  process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);

interface UserLspOptions {
  configPath?: string;
  env?: NodeJS.ProcessEnv;
  onLspConnection?: LspConnectionObserver;
  onLifecycleEvent?: LspLifecycleObserver;
  hasActiveWrites?: (root: string) => boolean;
  warn?: (reason: string) => void;
}

function warnInvalid(options: UserLspOptions) {
  options.warn?.(
    "Invalid user LSP settings. Check lsp.trustedRoots, lsp.disabledServers, lsp.servers and extension conflicts.",
  );
}

async function readUserSettings(options: UserLspOptions) {
  const path = resolvePath(options.configPath ?? getDefaultConfigPath(options.env));
  try {
    const user = JSON.parse(await readFile(path, "utf8")) as {
      lsp?: unknown;
      lspReloadToken?: unknown;
    };
    if (user?.lsp !== undefined)
      return {
        config: settingsSchema.parse(user.lsp),
        reloadToken: typeof user.lspReloadToken === "string" ? user.lspReloadToken : undefined,
      };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return undefined;
}

/** The project configuration merge intentionally never supplies executable definitions. */
async function readUserPolicy(options: UserLspOptions) {
  try {
    const settings = await readUserSettings(options);
    if (!settings) return;
    const { config, reloadToken } = settings;
    if (!config.enabled || !config.trustedRoots.length) return;
    return {
      // 离线包或程序文件可单独替换，显式热更新必须让相同配置重新发现依赖。
      revision: JSON.stringify([config, reloadToken]),
      load: () => discover(config, options),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") warnInvalid(options);
    return;
  }
}

async function canonicalRoots(roots: string[]) {
  const trusted = new Map<string, string>();
  for (const root of roots) {
    const canonical = await realpath(root).catch(() => undefined);
    // 已失效的授权路径可能被同名文件占用，只有现存目录才可作为工作区根。
    if (canonical && (await stat(canonical).catch(() => undefined))?.isDirectory()) {
      trusted.set(key(root), key(canonical));
      trusted.set(key(canonical), key(canonical));
    }
  }
  return trusted;
}

const requirements = new Map([
  ["gopls", "gopls + Go"],
  ["rust-analyzer", "rust-analyzer + Cargo / rustc"],
  ["clangd", "clangd + headers"],
  ["dart", "Dart SDK / Flutter"],
  ["jdtls", "JDT LS + JDK 21+"],
  ["csharp-ls", "csharp-ls + .NET 10 SDK"],
]);

export async function inspectUserLsp(workspacePath: string, env = process.env) {
  if (!isAbsolute(workspacePath)) throw new Error("Expected an absolute workspace root");
  const root = await realpath(workspacePath);
  if (!(await stat(root)).isDirectory()) throw new Error("Invalid workspace root");
  const config = (await readUserSettings({ env }))?.config;
  const enabled = config?.enabled ?? false;
  const trusted = (await canonicalRoots(config?.trustedRoots ?? [])).has(key(root));
  const status = !enabled ? "disabled" : !trusted ? "untrusted" : "available";
  const explicit = config?.servers;
  if (!explicit) {
    const [{ servers, optional }, shellcheck, shfmt] = await Promise.all([
      defaultServers(env, "status"),
      findTool(env, "shellcheck"),
      findTool(env, "shfmt"),
    ]);
    const shellTools = "ShellCheck " + (shellcheck ? "✓" : "−") + " · shfmt " + (shfmt ? "✓" : "−");
    const available = new Set(servers.map((s) => s.id));
    return lspStatusSchema.parse({
      root,
      enabled,
      trusted,
      source: "automatic",
      servers: lspManagedIdSchema.options.map((id) => {
        const pack = optional.find((item) => item.id === id);
        const switchedOff = config?.disabledServers?.includes(id) ?? false;
        const item = { id, ...pack, switchedOff };
        if (switchedOff && (pack?.packInstalled ?? available.has(id)))
          return { ...item, status: "disabled" };
        if (!available.has(id)) return { ...item, status: "missing", detail: requirements.get(id) };
        return { ...item, status, ...(id === "bash" ? { detail: shellTools } : {}) };
      }),
    });
  }
  const ids = new Set(explicit.map((s) => s.id));
  const installed = await Promise.all(explicit.map(isInstalled));
  let invalid = installed.includes(false);
  if (!invalid && explicit.length) {
    // 与真实管理器共用扩展名和服务器冲突检查；查询前不会分配连接。
    try {
      await createLspManager(explicit).close();
    } catch {
      invalid = true;
    }
  }
  return lspStatusSchema.parse({
    root,
    enabled,
    trusted,
    source: "explicit",
    servers: [...ids].map((id, i) => {
      if (invalid) return { id, status: installed[i] === false ? "missing" : "invalid" };
      return { id, status };
    }),
  });
}

async function discover(
  config: z.infer<typeof settingsSchema>,
  options: UserLspOptions,
): Promise<UserLspManager | undefined> {
  try {
    const candidates =
      config.servers?.map((server) => ({ ...server, reuse: false })) ??
      (await defaultServers(options.env ?? process.env, "load")).servers;
    if (
      !candidates.length ||
      (config.servers && !(await Promise.all(candidates.map(isInstalled))).every(Boolean))
    ) {
      options.warn?.("lsp.servers: no usable language server or invalid executable");
      return;
    }
    const disabled = new Set<string>(config.disabledServers);
    const servers = config.servers ? candidates : candidates.filter((s) => !disabled.has(s.id));
    if (!servers.length) return;
    const trusted = await canonicalRoots(config.trustedRoots);
    if (!trusted.size) return;
    const trustedCanonicalValues = new Set(trusted.values());
    // 实时按 realpath 对齐逻辑工作区与规范授权根：支持经目录联接打开已授权规范根，同时拒绝改向未授权目标的陈旧联接。
    const resolveTrustedCanonical = (root: string): string | undefined => {
      if (!isAbsolute(root)) return undefined;
      try {
        const canonical = key(realpathSync(root));
        return trustedCanonicalValues.has(canonical) ? canonical : undefined;
      } catch {
        return undefined;
      }
    };
    const manager = createLspManager(
      servers,
      resolveTrustedCanonical,
      undefined,
      options.onLspConnection,
      !options.onLifecycleEvent && options.warn
        ? (serverId, code, stderr) =>
            options.warn?.(
              `LSP ${serverId} (${code}) stderr: ${redactLspDiagnosticText(stderr.slice(-512)).text}`,
            )
        : undefined,
      options.onLifecycleEvent,
      { hasActiveWrites: options.hasActiveWrites },
    );
    const extensions = [
      ...new Set(
        servers.flatMap((server) =>
          "auxiliary" in server && server.auxiliary ? [] : Object.keys(server.extensions),
        ),
      ),
    ];
    const availableFor = (root: string) => Boolean(resolveTrustedCanonical(root));
    return {
      availableFor,
      extensionsFor: (root) => (availableFor(root) ? extensions : []),
      ...manager,
    };
  } catch {
    warnInvalid(options);
    return;
  }
}

export async function loadUserLsp(
  options: UserLspOptions = {},
): Promise<UserLspManager | undefined> {
  return (await readUserPolicy(options))?.load();
}

export function createLiveUserLsp(options: UserLspOptions = {}): LiveUserLsp {
  return createLiveLsp(() => readUserPolicy(options));
}
