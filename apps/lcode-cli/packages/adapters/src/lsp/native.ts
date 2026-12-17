import { constants } from "node:fs";
import { access, readFile, readdir, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import type { InstalledLspServer } from "./server.js";
import { hasRustSource } from "./cargo-workspace.js";
import { resolveClangdCompileCommandsDir } from "./project-root.js";
import { supportsRecursiveWatch } from "./workspace-watcher.js";

const target = `${process.platform}-${process.arch}`;
const suffix = process.platform === "win32" ? ".exe" : "";
const manifestSchema = z.object({
  schemaVersion: z.literal(1),
  target: z.literal(target),
  servers: z
    .array(
      z.object({
        id: z.string(),
        version: z.string(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/u),
      }),
    )
    .max(16),
});

async function executable(file: string) {
  try {
    await access(file, constants.X_OK);
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

// 根因：Linux 随包 phpantom、rust-analyzer、clangd 均动态链接 glibc（仅 gopls 为 CGO_ENABLED=0 静态链接），
// 在 Alpine/musl 环境误判 available 会在实际启动时必然触发 ENOENT。
// 修复依据：在 Linux 上检测运行进程 glibcVersionRuntime；缺失时仅保留静态链接的 gopls。
export function isMuslLinux(
  platform: NodeJS.Platform = process.platform,
  reportHeader?: Record<string, unknown>,
): boolean {
  if (platform !== "linux") return false;
  const header =
    reportHeader ??
    (process.report?.getReport() as { header?: Record<string, unknown> } | undefined)?.header;
  return Boolean(header && !("glibcVersionRuntime" in header));
}

function fallbackPosixToolDirs(
  env: NodeJS.ProcessEnv,
  name: string,
  hasExplicitPath: boolean,
): string[] {
  if (process.platform === "win32") return [];
  const home = env.HOME?.trim();
  const dirs: string[] = [];
  if (name === "cargo" || name === "rustc") {
    if (env.CARGO_HOME?.trim()) dirs.push(join(env.CARGO_HOME.trim(), "bin"));
    if (hasExplicitPath && home) dirs.push(join(home, ".cargo", "bin"));
  } else if (name === "go") {
    if (env.GOROOT?.trim()) dirs.push(join(env.GOROOT.trim(), "bin"));
    if (env.GOPATH?.trim()) dirs.push(join(env.GOPATH.trim(), "bin"));
    if (hasExplicitPath) {
      dirs.push("/usr/local/go/bin");
      if (home) dirs.push(join(home, "go", "bin"));
    }
  }
  if (hasExplicitPath) {
    dirs.push("/opt/homebrew/bin", "/usr/local/bin", "/snap/bin");
    if (home) dirs.push(join(home, ".local", "bin"));
  }
  return dirs;
}

function appendToolPathEnv(
  env: NodeJS.ProcessEnv,
  toolPaths: readonly (string | undefined)[],
): Record<string, string> {
  const existingRaw = env.PATH ?? env.Path ?? "";
  const existing = existingRaw.split(delimiter).filter(Boolean);
  const existingSet = new Set(existing);
  const extra: string[] = [];
  for (const tool of toolPaths) {
    if (!tool) continue;
    const dir = dirname(tool);
    if (!existingSet.has(dir)) {
      existingSet.add(dir);
      extra.push(dir);
    }
  }
  if (!extra.length) return {};
  return { PATH: [...existing, ...extra].join(delimiter) };
}

export async function findTool(env: NodeJS.ProcessEnv, name: string) {
  const rawPath = env.PATH ?? env.Path ?? "";
  const pathDirs = rawPath.split(delimiter).filter(Boolean);
  const seen = new Set<string>();
  const searchDirs = [...pathDirs, ...fallbackPosixToolDirs(env, name, pathDirs.length > 0)];
  for (const dir of searchDirs) {
    if (!isAbsolute(dir) || seen.has(dir)) continue;
    seen.add(dir);
    const path = join(dir, name + suffix);
    if (await executable(path)) return path;
  }
  return undefined;
}

async function clangHeaders(root: string) {
  const lib = join(root, "clangd/lib/clang");
  const versions = await readdir(lib).catch(() => []);
  for (const version of versions) {
    if (!/^\d+$/u.test(version)) continue;
    const path = join(lib, version, "include/stddef.h");
    if (
      await stat(path).then(
        (s) => s.isFile(),
        () => false,
      )
    )
      return true;
  }
  return false;
}

async function rustSettings(env: NodeJS.ProcessEnv) {
  // 上游 discover 在缺少标准库源码时会运行 rustup component add，Cargo 离线选项对此无效。
  const src = env.RUST_SRC_PATH;
  const hasSource = await hasRustSource(src);
  return {
    cargo: {
      ...(hasSource ? { sysroot: "discover", sysrootSrc: src } : { sysroot: null }),
      buildScripts: { enable: false },
      extraEnv: { CARGO_NET_OFFLINE: "true" },
    },
    procMacro: { enable: false },
    checkOnSave: false,
    // 开启原生内存语义诊断，使 Rust 的 diagnostics 与 Edit/Write 写后反馈可用；
    // 仍禁用 checkOnSave/buildScripts/procMacro 以保持离线安全与低开销。
    // 未开启实验诊断时，方法拼写错误 E0599 会被漏报。只启用内存分析，由调用方复核候选。
    diagnostics: { enable: true, experimental: { enable: true } },
  };
}
const go = {
  staticcheck: false,
  vulncheck: "Off",
  telemetryPrompt: false,
};

export async function nativeServers(
  root: string,
  env: NodeJS.ProcessEnv,
): Promise<InstalledLspServer[]> {
  const manifest = await readFile(join(root, "manifest.json"), "utf8")
    .then((text) => manifestSchema.parse(JSON.parse(text)))
    .catch(() => undefined);
  if (!manifest) return [];
  const ids = new Set(manifest.servers.map((entry) => entry.id));
  const musl = isMuslLinux();
  const rust = await rustSettings(env);
  const cargoPath = !musl && ids.has("rust-analyzer") ? await findTool(env, "cargo") : undefined;
  const rustcPath = cargoPath ? await findTool(env, "rustc") : undefined;
  const goPath = ids.has("gopls") ? await findTool(env, "go") : undefined;
  // clangd 默认在预编译头未就绪时返回文本猜测，成员查询需要语义解析以排除无关标识符。
  const clangArgs = [
    "-j=2",
    "--background-index",
    "--enable-config=false",
    "--clang-tidy=false",
    "--completion-parse=always",
  ];
  const candidates: InstalledLspServer[] = [
    {
      id: "phpantom",
      command: join(root, "phpantom", "phpantom_lsp" + suffix),
      args: [],
      extensions: { ".php": "php", ".phtml": "php" },
      // 按 Composer 根/清单精确区分 vendor 依赖目录（触发失效）与普通业务目录如 src/vendor/（正常热同步）。
      watchComposerVendorTypes: true,
    },
    {
      id: "gopls",
      command: join(root, "gopls", "gopls" + suffix),
      args: ["serve"],
      extensions: { ".go": "go" },
      heavy: true,
      projectRootMode: "go",
      // 固定 -mod=readonly 会绕过模块和工作区的自动 vendor，读到不同于 go build 的依赖。
      // 由现代 Go 默认选择 vendor 或 readonly；禁读用户 go env，避免持久化的 GOFLAGS=-mod=mod 改写清单。
      environment: { GOENV: "off", ...appendToolPathEnv(env, [goPath]) },
      settings: { gopls: go },
      initializationOptions: go,
    },
    {
      id: "rust-analyzer",
      command: join(root, "rust-analyzer", "rust-analyzer" + suffix),
      args: [],
      extensions: { ".rs": "rust" },
      watchIgnoredDirs: ["target"],
      heavy: true,
      projectRootMode: "rust",
      cargoPath,
      rustcPath,
      waitForRust: true,
      environment: { RUSTUP_AUTO_INSTALL: "0", ...appendToolPathEnv(env, [cargoPath, rustcPath]) },
      settings: { "rust-analyzer": rust },
      initializationOptions: rust,
    },
    {
      id: "clangd",
      command: join(root, "clangd", "bin", "clangd" + suffix),
      // 关闭后台索引时头文件查询只会返回自身声明。保留编译数据库索引，限制并行度。
      args: clangArgs,
      prepare: async (serverRoot, sourceRoot) => {
        // 仅按子工程根复核会漏掉指向工作区内同级输出目录的链接；关闭 .clangd 配置后必须显式指定 .cache。
        const dbDir = await resolveClangdCompileCommandsDir(serverRoot, sourceRoot);
        return {
          args: dbDir ? [...clangArgs, `--compile-commands-dir=${dbDir}`] : clangArgs,
          cleanup: async () => {},
        };
      },
      heavy: true,
      projectRootMode: "clangd",
      workspaceIncompleteOps: "cross_file",
      extensions: {
        ".c": "c",
        ".h": "c",
        ".cc": "cpp",
        ".cpp": "cpp",
        ".cxx": "cpp",
        ".hh": "cpp",
        ".hpp": "cpp",
        ".hxx": "cpp",
        ".m": "objective-c",
        ".mm": "objective-cpp",
        ".cu": "cuda",
        ".cuh": "cuda",
      },
    },
  ];
  const installed = await Promise.all(
    candidates.map(async (server) => {
      if (!ids.has(server.id) || !(await executable(server.command))) return false;
      if (musl && server.id !== "gopls") return false;
      if (server.id === "rust-analyzer") return Boolean(cargoPath && rustcPath);
      if (server.id === "gopls") return Boolean(goPath);
      if (server.id === "clangd") return clangHeaders(root);
      return true;
    }),
  );
  // PHPantom 与 gopls 通过工作区递归监视器 + workspace/didChangeWatchedFiles 热同步复用；
  // 无原生递归监视的平台维持逐次释放。
  const canWatch = supportsRecursiveWatch();
  return candidates
    .filter((_, index) => installed[index])
    .map((server) => {
      if (server.id === "phpantom" || server.id === "gopls") {
        return {
          ...server,
          reuse: canWatch,
          ...(canWatch ? { watchMode: "didChangeWatchedFiles" as const } : {}),
        };
      }
      const reuse = canWatch;
      if (server.id === "clangd" && reuse) {
        // clangd 不会在下一次 didOpen 前可靠重读编译数据库；配置和源码变化都须重建，
        // 仅锚定排除工程根下的 .cache/clangd 后台索引目录，避免误忽略 .cache/compile_commands.json 或 .cache/ 子工程。
        return {
          ...server,
          reuse,
          watchMode: "invalidate" as const,
          watchIgnoredPaths: [".cache/clangd"],
        };
      }
      return { ...server, reuse: reuse && server.id === "rust-analyzer" };
    });
}
