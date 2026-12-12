import { constants } from "node:fs";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { basename, isAbsolute, join, resolve } from "node:path";
import { isSea } from "node:sea";
import { z } from "zod";
import type { LspManager } from "@lcode/contracts";
import { lspServerSchema } from "@lcode/shared";
import { getDefaultConfigPath, resolvePath } from "../config/file-config.adapter.js";
import { createLspManager, type InstalledLspServer } from "./index.js";
import { nativeServers } from "./native.js";
import { optionalServers } from "./optional.js";
import { vueServer } from "./vue.js";

const settingsSchema = z.strictObject({
  enabled: z.boolean(),
  trustedRoots: z.array(z.string().refine(isAbsolute)).max(512),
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

async function bundledServers(env: NodeJS.ProcessEnv): Promise<InstalledLspServer[]> {
  if (isSea()) return [];
  // CJS 发行包以入口所在目录为准，源码测试从固定的同级 CLI 构建目录取资源。
  const dist =
    typeof __dirname === "string"
      ? __dirname
      : fileURLToPath(new URL("../../../cli/dist/", import.meta.url));
  const root = join(dist, "packages", "language-servers");
  const [native, vue] = await Promise.all([nativeServers(root, env), vueServer(root)]);
  const candidates: InstalledLspServer[] = [
    {
      id: "typescript",
      command: process.execPath,
      args: [join(root, "typescript-language-server", "lib", "cli.mjs"), "--stdio"],
      tsserverPath: join(root, "typescript", "lib", "tsserver.js"),
      extensions: {
        ".ts": "typescript",
        ".tsx": "typescriptreact",
        ".mts": "typescript",
        ".cts": "typescript",
        ".js": "javascript",
        ".jsx": "javascriptreact",
        ".mjs": "javascript",
        ".cjs": "javascript",
      },
    },
    {
      id: "basedpyright",
      basedpyright: true,
      reuse: false,
      command: process.execPath,
      args: [join(root, "basedpyright", "langserver.index.js"), "--stdio"],
      extensions: { ".py": "python", ".pyi": "python" },
    },
    ...native,
    ...(vue ? [vue] : []),
  ];
  const installed = await Promise.all(candidates.map(isInstalled));
  return candidates.filter((_, i) => installed[i]);
}

async function defaultServers(env: NodeJS.ProcessEnv) {
  const packs = resolve(getDefaultConfigPath(env), "../..", "language-servers");
  const [bundled, optional] = await Promise.all([bundledServers(env), optionalServers(packs, env)]);
  return [...bundled, ...optional];
}

const key = (path: string) =>
  process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);

/** The project configuration merge intentionally never supplies executable definitions. */
export async function loadUserLsp(
  options: { configPath?: string; env?: NodeJS.ProcessEnv; warn?: (reason: string) => void } = {},
): Promise<UserLspManager | undefined> {
  try {
    const path = resolvePath(options.configPath ?? getDefaultConfigPath(options.env));
    const user = JSON.parse(await readFile(path, "utf8")) as { lsp?: unknown };
    if (!user?.lsp) return;
    const config = settingsSchema.parse(user.lsp);
    if (!config.enabled || !config.trustedRoots.length) return;
    const servers =
      config.servers?.map((server) => ({ ...server, reuse: false })) ??
      (await defaultServers(options.env ?? process.env));
    if (
      !servers.length ||
      (config.servers && !(await Promise.all(servers.map(isInstalled))).every(Boolean))
    ) {
      options.warn?.("lsp.servers: no usable language server or invalid executable");
      return;
    }
    const trusted = new Map<string, string>();
    for (const root of config.trustedRoots) {
      const canonical = await realpath(root).catch(() => undefined);
      if (canonical) {
        trusted.set(key(root), key(canonical));
        trusted.set(key(canonical), key(canonical));
      }
    }
    if (!trusted.size) return;
    const manager = createLspManager(servers, (root) => trusted.get(key(root)));
    const extensions = servers.flatMap((server) => Object.keys(server.extensions));
    const availableFor = (root: string) => isAbsolute(root) && trusted.has(key(root));
    return {
      availableFor,
      extensionsFor: (root) => (availableFor(root) ? extensions : []),
      ...manager,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      options.warn?.(
        "Invalid user LSP settings. Check lsp.trustedRoots, lsp.servers and extension conflicts.",
      );
    return;
  }
}
