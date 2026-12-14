import { createHash, randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { Emitter, type Event } from "@lcode/rpc";
import {
  lspDisabledServersSchema,
  lspOptionalIdSchema,
  lspServerSchema,
  lspSettingsChangeSchema,
  lspSettingsTargetSchema,
  lspStatusSchema,
  lspWorkspaceStatusesRequestSchema,
  projectMemberWorkspaceIdentity,
  type AppSettings,
} from "@lcode/shared";
import {
  getUserCliConfigPath,
  resolveCliDataBaseDir,
} from "#src/domains/extensions/plugins/pluginConfigDiscovery.js";
import {
  readConfigDocument,
  updateConfigDocument,
} from "#src/domains/extensions/remote-sync/configDocument.js";
import type { ISettingService } from "./setting.js";
import { prepareCargo } from "./lspCargo.js";
import { autoFetch, createLspDependencies } from "./lspDependencies.js";
import {
  installLspPackage,
  managedPack,
  managedRuntimeSdk,
  type PackageInstaller,
} from "./lspPackages.js";

const userConfig = z.strictObject({
  enabled: z.boolean(),
  trustedRoots: z.array(z.string().refine(isAbsolute)).max(512),
  disabledServers: lspDisabledServersSchema.optional(),
  servers: z.array(lspServerSchema).max(64).optional(),
});

function readLsp(document: Record<string, unknown>): z.infer<typeof userConfig> {
  if (document.lsp === undefined) return { enabled: false, trustedRoots: [] };
  // 校验后仍使用原对象，避免 schema 的字符串规范化改写用户的显式服务器定义。
  if (!userConfig.safeParse(document.lsp).success)
    throw new Error("Invalid user LSP configuration");
  return document.lsp as z.infer<typeof userConfig>;
}

const pathKey = (path: string) =>
  process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);

async function matchingRoots(roots: string[], root: string) {
  const canonical = pathKey(root);
  return Promise.all(
    roots.map(async (entry) => {
      if (pathKey(entry) === canonical) return true;
      const resolved = await realpath(entry).catch(() => undefined);
      return resolved !== undefined && pathKey(resolved) === canonical;
    }),
  );
}

type SettingsMethods = Required<
  Pick<
    ISettingService,
    | "getLspSettings"
    | "updateLspSettings"
    | "notifyLspWorkspaceActivated"
    | "getLspWorkspaceStatuses"
    | "onDynamicLspWorkspaceStatusesChanged"
  >
> & { dispose(): Promise<void> };

function localWorkspaceKeys(settings: AppSettings) {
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
      if (!project.workspaceIdentity?.trim())
        for (const path of project.sourceFolderPaths) paths.add(pathKey(path));
      continue;
    }
    for (const member of project.members) {
      if (
        (member.enabled || member.id === project.primaryMemberId) &&
        !projectMemberWorkspaceIdentity(member, project.workspaceIdentity)?.trim()
      )
        paths.add(pathKey(member.path));
    }
  }
  return paths;
}

function serverRevision(config: z.infer<typeof userConfig>) {
  return createHash("sha256")
    .update(JSON.stringify(config.servers ?? null))
    .digest("hex");
}

function automaticRust(config: z.infer<typeof userConfig>) {
  return config.enabled && !config.servers && !config.disabledServers?.includes("rust-analyzer");
}

/** 只装配在本地桌面设置 attachment，不向通用 SettingService 或 Agent 工具注册。 */
export function createLspSettings(
  getSettings: () => Promise<AppSettings>,
  inspect: (root: string, dataBaseDir: string) => Promise<unknown>,
  install: PackageInstaller = installLspPackage,
  prepare: typeof prepareCargo = prepareCargo,
  connections?: {
    roots(): string[];
    serversByRoot?(): Map<string, string[]>;
    notifyConfigChanged?(): void;
    onDidChange: Event<void>;
  },
): SettingsMethods {
  const changed = new Emitter<void>();
  const dependencies = createLspDependencies(
    prepare,
    () => changed.fire(),
    () => connections?.notifyConfigChanged?.(),
  );
  const subscription = connections?.onDidChange(() => changed.fire());
  async function localRoot(workspacePath: string, known?: ReadonlySet<string>) {
    if (!isAbsolute(workspacePath) || !isAbsolute(getUserCliConfigPath())) {
      throw new Error("Invalid LSP target");
    }
    if (!(known ?? localWorkspaceKeys(await getSettings())).has(pathKey(workspacePath)))
      throw new Error("Unknown local workspace");
    const root = await realpath(workspacePath);
    if (!(await stat(root)).isDirectory()) throw new Error("Invalid workspace directory");
    return root;
  }

  function dependencyTarget(workspacePath: string, root: string, path: string) {
    return {
      path,
      root,
      workspaceKeys: [pathKey(workspacePath), pathKey(root)],
      async allowed(document: Record<string, unknown>) {
        if (!autoFetch(document)) return false;
        const config = readLsp(document);
        if (
          !automaticRust(config) ||
          !config.trustedRoots.some((entry) => pathKey(entry) === pathKey(root))
        )
          return false;
        return (await localRoot(workspacePath)) === root && getUserCliConfigPath() === path;
      },
    };
  }

  const inspectFlights = new Map<string, Promise<unknown>>();
  let inspectGeneration = 0;
  // 根因：单飞探测仅按 (root, dataBaseDir) 复用，写后并发读会搭便车拿到写前旧探测快照。
  // 修复依据：写操作递增 inspectGeneration 并清空在途表，读路径携带起始代次隔离复用并复核。
  const invalidateInspectFlights = () => {
    inspectGeneration++;
    inspectFlights.clear();
  };
  function inspectSingleFlight(root: string, dataBaseDir: string, gen: number): Promise<unknown> {
    const key = `${pathKey(root)}\0${pathKey(dataBaseDir)}\0${gen}`;
    const existing = inspectFlights.get(key);
    if (existing) return existing;
    const flight = Promise.resolve()
      .then(() => inspect(root, dataBaseDir))
      .finally(() => {
        if (inspectFlights.get(key) === flight) inspectFlights.delete(key);
      });
    inspectFlights.set(key, flight);
    return flight;
  }

  return {
    async dispose() {
      subscription?.dispose();
      changed.dispose();
      await dependencies.dispose();
    },
    onDynamicLspWorkspaceStatusesChanged: () => changed.event,
    async getLspWorkspaceStatuses(request) {
      const { workspacePaths } = lspWorkspaceStatusesRequestSchema.parse(request);
      const path = getUserCliConfigPath();
      if (!isAbsolute(path)) throw new Error("Invalid user configuration directory");
      const known = localWorkspaceKeys(await getSettings());
      const roots = await Promise.all(
        workspacePaths.map((workspacePath) =>
          localRoot(workspacePath, known).catch(() => undefined),
        ),
      );
      const document = await readConfigDocument(path);
      const config = readLsp(document);
      const autoFetchEnabled = autoFetch(document);
      const trustedKeys = new Set(config.trustedRoots.map(pathKey));
      if (roots.some((root) => root && !trustedKeys.has(pathKey(root)))) {
        // 每批只解析一次授权别名，不能按项目数重复遍历整个授权表。
        await Promise.all(
          config.trustedRoots.map(async (entry) => {
            const canonical = await realpath(entry).catch(() => undefined);
            if (canonical) trustedKeys.add(pathKey(canonical));
          }),
        );
      }
      if (path !== getUserCliConfigPath()) throw new Error("Profile changed");
      const live = new Set(connections?.roots().map(pathKey));
      const serversByKey = new Map<string, string[]>();
      for (const [liveRoot, ids] of connections?.serversByRoot?.() ?? []) {
        const normalized = pathKey(liveRoot);
        const existing = serversByKey.get(normalized);
        serversByKey.set(normalized, existing ? [...new Set([...existing, ...ids])].sort() : ids);
      }
      return workspacePaths.map((workspacePath, index) => {
        const root = roots[index];
        if (!root) return { workspacePath };
        const key = pathKey(root);
        const trusted = trustedKeys.has(key);
        const running = config.enabled && trusted && live.has(key);
        const activeServers = running ? serversByKey.get(key) : undefined;
        const dependencyStatus =
          autoFetchEnabled && trusted && automaticRust(config)
            ? dependencies.status(path, root)
            : undefined;
        return {
          workspacePath,
          root,
          trusted,
          enabled: config.enabled,
          running,
          ...(activeServers?.length ? { activeServers } : {}),
          ...(dependencyStatus ? { dependencyStatus } : {}),
        };
      });
    },
    async notifyLspWorkspaceActivated(target) {
      const { workspacePath } = lspSettingsTargetSchema.parse(target);
      const path = getUserCliConfigPath();
      if (!isAbsolute(path)) return;
      if (!isAbsolute(workspacePath)) throw new Error("Invalid LSP target");
      await dependencies.activate(path, pathKey(workspacePath), async () =>
        dependencyTarget(workspacePath, await localRoot(workspacePath), path),
      );
    },
    async getLspSettings(target) {
      const { workspacePath } = lspSettingsTargetSchema.parse(target);
      const root = await localRoot(workspacePath);
      const path = getUserCliConfigPath();
      const startGeneration = inspectGeneration;
      const initial = readLsp(await readConfigDocument(path));
      const discovery = await inspectSingleFlight(root, resolveCliDataBaseDir(), startGeneration)
        .then((result) => lspStatusSchema.parse(result))
        .catch(() => null);
      // CLI 探测期间可能撤权或切换目标，不能把旧工作区的状态投影到当前页面。
      if ((await localRoot(workspacePath)) !== root || getUserCliConfigPath() !== path)
        throw new Error("Workspace changed");
      const document = await readConfigDocument(path);
      const config = readLsp(document);
      const matches = await matchingRoots(config.trustedRoots, root);
      const trusted = matches.includes(true);
      const source = config.servers === undefined ? "automatic" : "explicit";
      const current =
        discovery &&
        startGeneration === inspectGeneration &&
        JSON.stringify(initial.disabledServers) === JSON.stringify(config.disabledServers) &&
        discovery.root === root &&
        discovery.trusted === trusted &&
        discovery.enabled === config.enabled &&
        discovery.source === source;
      const servers =
        current && source === "automatic"
          ? await Promise.all(
              discovery.servers.map(async (server) => {
                const id = lspOptionalIdSchema.safeParse(server.id);
                if (!id.success) return server;
                const base = resolve(path, "../..", "language-servers");
                const managed = await managedPack(base, id.data);
                if (id.data === "dart") return { ...server, managed };
                return { ...server, managed, managedSdk: await managedRuntimeSdk(base, id.data) };
              }),
            )
          : null;
      const autoFetchDependencies = autoFetch(document);
      const dependencyStatus =
        autoFetchDependencies && trusted && automaticRust(config)
          ? dependencies.status(path, root)
          : undefined;
      return {
        root,
        trusted,
        autoFetchDependencies,
        ...(dependencyStatus ? { dependencyStatus } : {}),
        enabled: config.enabled,
        source,
        ...(source === "explicit" ? { revision: serverRevision(config) } : {}),
        servers,
      };
    },
    async updateLspSettings(request) {
      const change = lspSettingsChangeSchema.parse(request);
      const { workspacePath, root, kind } = change;
      const path = getUserCliConfigPath();
      if (!isAbsolute(path)) {
        throw new Error("Invalid user configuration directory");
      }
      const checkRoot = async () => {
        if ((await localRoot(workspacePath)) !== root || getUserCliConfigPath() !== path)
          throw new Error("Workspace changed");
      };
      if (kind === "retryDependencies") {
        await checkRoot();
        if (!(await dependencies.schedule(dependencyTarget(workspacePath, root, path), true)))
          return "conflict";
        return;
      }
      if (kind === "package") {
        if (change.action === "import" && !isAbsolute(change.directory))
          throw new Error("Invalid archive directory");
        await checkRoot();
        if (readLsp(await readConfigDocument(path)).servers) return "conflict";
        return install(resolve(path, "../..", "language-servers"), change, async (apply) => {
          const written = await updateConfigDocument(path, async (current) => {
            await checkRoot();
            if (readLsp(current).servers) return;
            await apply();
            return { ...current, lspReloadToken: randomUUID() };
          });
          if (!written) return "conflict";
          invalidateInspectFlights();
          connections?.notifyConfigChanged?.();
        });
      }
      let conflict = false;
      const written = await updateConfigDocument(path, async (current) => {
        const config = readLsp(current);
        await checkRoot();
        if (kind === "autoFetchDependencies") {
          if (autoFetch(current) === change.value) return;
          return { ...current, lspAutoFetchDependencies: change.value };
        }
        if (kind === "reload") return { ...current, lspReloadToken: randomUUID() };
        if (kind === "restore") {
          if (!config.servers || change.revision !== serverRevision(config)) {
            conflict = true;
            return;
          }
          const lsp = { ...config };
          delete lsp.servers;
          return { ...current, lsp, lspReloadToken: randomUUID() };
        }
        if (kind === "server") {
          if (config.servers) {
            conflict = true;
            return;
          }
          const disabled = new Set(config.disabledServers);
          if (disabled.has(change.id) !== change.value) return;
          if (change.value) disabled.delete(change.id);
          else disabled.add(change.id);
          const lsp = { ...config };
          if (disabled.size) lsp.disabledServers = [...disabled];
          else delete lsp.disabledServers;
          return { ...current, lsp, lspReloadToken: randomUUID() };
        }
        const { value } = change;
        if (kind === "enabled") {
          if (config.enabled === value) return;
          return { ...current, lsp: { ...config, enabled: value } };
        }
        const matches = await matchingRoots(config.trustedRoots, root);
        if (matches.includes(true) === value) return;
        const trustedRoots = value
          ? [...config.trustedRoots, root]
          : config.trustedRoots.filter((_, index) => !matches[index]);
        const lsp = { ...config, trustedRoots };
        userConfig.parse(lsp);
        return { ...current, lsp };
      });
      if (conflict) return "conflict";
      if (written) {
        invalidateInspectFlights();
        if (kind === "enabled" || kind === "trusted") changed.fire();
        if (kind !== "autoFetchDependencies") connections?.notifyConfigChanged?.();
      }
      if (kind === "reload" || (kind === "server" && change.id !== "rust-analyzer")) return;
      if (kind !== "restore" && !change.value) {
        dependencies.cancel(path, kind === "trusted" ? root : undefined);
      } else if (written) {
        await dependencies.schedule(dependencyTarget(workspacePath, root, path));
      }
    },
  };
}
