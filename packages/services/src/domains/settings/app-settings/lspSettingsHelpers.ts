import { createHash, randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import {
  lspDisabledServersSchema,
  lspServerSchema,
  projectMemberWorkspaceIdentity,
  type AppSettings,
  type LspSettingsChange,
} from "@lcode/shared";

export const userLspConfigSchema = z.strictObject({
  enabled: z.boolean(),
  trustedRoots: z.array(z.string().refine(isAbsolute)).max(512),
  disabledServers: lspDisabledServersSchema.optional(),
  servers: z.array(lspServerSchema).max(64).optional(),
});

export type UserLspConfig = z.infer<typeof userLspConfigSchema>;

export function readLsp(document: Record<string, unknown>): UserLspConfig {
  if (document.lsp === undefined) return { enabled: false, trustedRoots: [] };
  // 校验后仍使用原对象，避免 schema 的字符串规范化改写用户的显式服务器定义。
  if (!userLspConfigSchema.safeParse(document.lsp).success) {
    throw new Error("Invalid user LSP configuration");
  }
  return document.lsp as UserLspConfig;
}

export const pathKey = (path: string) => {
  const resolved = resolve(path);
  if (process.platform === "win32") return resolved.toLowerCase();
  if (process.platform === "darwin") {
    return resolved.normalize("NFC").replace(/^\/(var|tmp|etc)(?=\/|$)/u, "/private/$1");
  }
  return resolved;
};

/**
 * 根因：此前 `localRoot` 仅做原始 `known.has(pathKey(workspacePath))`，当设置中存有符号链接路径或 macOS APFS 大小写别名时，
 * 传入规范化 `root` 会报 `"Unknown local workspace"` 并丢失工作区状态。
 * 修复依据：先直接比对原路径与规范根键，未命中时再对已记录本地工作区执行 `realpath` 回退比对。
 */
export async function matchesKnownLocalWorkspace(
  known: ReadonlySet<string>,
  workspacePath: string,
  canonicalRoot: string,
): Promise<boolean> {
  const canonicalKey = pathKey(canonicalRoot);
  if (known.has(canonicalKey) || known.has(pathKey(workspacePath))) return true;
  for (const entry of known) {
    const resolved = await realpath(entry).catch(() => undefined);
    if (resolved && pathKey(resolved) === canonicalKey) return true;
  }
  return false;
}

export async function matchingRoots(roots: string[], root: string) {
  const canonical = pathKey(root);
  return Promise.all(
    roots.map(async (entry) => {
      if (pathKey(entry) === canonical) return true;
      const resolved = await realpath(entry).catch(() => undefined);
      return resolved !== undefined && pathKey(resolved) === canonical;
    }),
  );
}

export function localWorkspaceKeys(settings: AppSettings) {
  const paths = new Set(settings.recentProjects.map(pathKey));
  for (const entry of settings.lastWorkspaceSession ?? []) {
    if (entry.kind === "local") paths.add(pathKey(entry.workspacePath));
  }
  // 组合的非主目录不一定有单独的标签；不能从来源目录数量推断远端或停用成员的资格。
  const projects: readonly import("@lcode/shared").ProjectDefinition[] =
    settings.projectDefinitions?.projects ?? settings.localProjects;
  for (const project of projects) {
    if (project.archivedAt) continue;
    if (!project.members) {
      if (!project.workspaceIdentity?.trim()) {
        for (const path of project.sourceFolderPaths) paths.add(pathKey(path));
      }
      continue;
    }
    for (const member of project.members) {
      if (
        (member.enabled || member.id === project.primaryMemberId) &&
        !projectMemberWorkspaceIdentity(member, project.workspaceIdentity)?.trim()
      ) {
        paths.add(pathKey(member.path));
      }
    }
  }
  return paths;
}

export function serverRevision(config: UserLspConfig) {
  return createHash("sha256")
    .update(JSON.stringify(config.servers ?? null))
    .digest("hex");
}

export function automaticRust(config: UserLspConfig) {
  return config.enabled && !config.servers && !config.disabledServers?.includes("rust-analyzer");
}

export function automaticJava(config: UserLspConfig) {
  return config.enabled && !config.servers && !config.disabledServers?.includes("jdtls");
}

export async function canonicalDirectory(workspacePath: string) {
  const root = await realpath(workspacePath);
  if (!(await stat(root)).isDirectory()) throw new Error("Invalid workspace directory");
  return root;
}

export async function resolveTrustedRootKeySet(
  trustedRoots: readonly string[],
  candidateRoots: ReadonlyArray<string | undefined>,
) {
  const trustedKeys = new Set(trustedRoots.map(pathKey));
  if (candidateRoots.some((root) => root && !trustedKeys.has(pathKey(root)))) {
    // 每批只解析一次授权别名，不能按项目数重复遍历整个授权表。
    await Promise.all(
      trustedRoots.map(async (entry) => {
        const canonical = await realpath(entry).catch(() => undefined);
        if (canonical) trustedKeys.add(pathKey(canonical));
      }),
    );
  }
  return trustedKeys;
}

export function normalizeLiveServersByRoot(entries?: Iterable<[string, string[]]>) {
  const serversByKey = new Map<string, string[]>();
  for (const [liveRoot, ids] of entries ?? []) {
    const normalized = pathKey(liveRoot);
    const existing = serversByKey.get(normalized);
    serversByKey.set(normalized, existing ? [...new Set([...existing, ...ids])].sort() : ids);
  }
  return serversByKey;
}

export function buildDependencyTarget(params: {
  workspacePath: string;
  root: string;
  path: string;
  currentConfigPath: () => string;
  getSettings: () => Promise<AppSettings>;
  autoFetchEnabled: (doc: Record<string, unknown>) => boolean;
  isJavaRuntimeReady: (packsRoot: string, root: string) => Promise<boolean>;
}) {
  const { workspacePath, root, path } = params;
  const canonicalRootKey = pathKey(root);
  const packsRoot = resolve(path, "../..", "language-servers");
  return {
    path,
    packsRoot,
    root,
    workspaceKeys: [pathKey(workspacePath), canonicalRootKey],
    async allowed(document: Record<string, unknown>) {
      if (!params.autoFetchEnabled(document) || params.currentConfigPath() !== path) return false;
      const config = readLsp(document);
      const rust = automaticRust(config);
      const java =
        document.lspMavenAutoFetchConfirmed === true &&
        automaticJava(config) &&
        (await params.isJavaRuntimeReady(packsRoot, root));
      if (!rust && !java) return false;
      if (!(await matchingRoots(config.trustedRoots, root)).includes(true)) return false;
      const canonical = await realpath(root).catch(() => undefined);
      if (!canonical || pathKey(canonical) !== canonicalRootKey) return false;
      if (
        !(await stat(canonical).then(
          (info) => info.isDirectory(),
          () => false,
        ))
      ) {
        return false;
      }
      const known = localWorkspaceKeys(await params.getSettings());
      if (await matchesKnownLocalWorkspace(known, workspacePath, canonical)) {
        return { rust, java };
      }
      return false;
    },
  };
}

export type DirectLspSettingsChange = Exclude<
  LspSettingsChange,
  { kind: "retryDependencies" | "package" }
>;

export async function applyLspSettingsMutation(
  current: Record<string, unknown>,
  config: UserLspConfig,
  change: DirectLspSettingsChange,
): Promise<Record<string, unknown> | "conflict" | undefined> {
  if (change.kind === "autoFetchDependencies") {
    // 旧开关只授权 Cargo；不能在读取或重复写入旧值时静默扩大联网范围。
    const enabled = current.lspAutoFetchDependencies === true;
    if (change.value) {
      if (enabled) return undefined;
      return {
        ...current,
        lspAutoFetchDependencies: true,
        lspMavenAutoFetchConfirmed: true,
      };
    }
    if (!enabled && current.lspMavenAutoFetchConfirmed === undefined) return undefined;
    const next: Record<string, unknown> = { ...current, lspAutoFetchDependencies: false };
    delete next.lspMavenAutoFetchConfirmed;
    return next;
  }
  if (change.kind === "reload") return { ...current, lspReloadToken: randomUUID() };
  if (change.kind === "restore") {
    if (!config.servers || change.revision !== serverRevision(config)) return "conflict";
    const lsp = { ...config };
    delete lsp.servers;
    return { ...current, lsp, lspReloadToken: randomUUID() };
  }
  if (change.kind === "server") {
    if (config.servers) return "conflict";
    const disabled = new Set(config.disabledServers);
    if (disabled.has(change.id) !== change.value) return undefined;
    if (change.value) disabled.delete(change.id);
    else disabled.add(change.id);
    const lsp = { ...config };
    if (disabled.size) lsp.disabledServers = [...disabled];
    else delete lsp.disabledServers;
    return { ...current, lsp, lspReloadToken: randomUUID() };
  }
  if (change.kind === "enabled") {
    if (config.enabled === change.value) return undefined;
    return { ...current, lsp: { ...config, enabled: change.value } };
  }
  const matches = await matchingRoots(config.trustedRoots, change.root);
  if (matches.includes(true) === change.value) return undefined;
  const trustedRoots = change.value
    ? [...config.trustedRoots, change.root]
    : config.trustedRoots.filter((_, index) => !matches[index]);
  const lsp = { ...config, trustedRoots };
  userLspConfigSchema.parse(lsp);
  return { ...current, lsp };
}
