import { createHash, randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import {
  isLCodeFileLockTimeoutError,
  lspDisabledServersSchema,
  lspOptionalIdSchema,
  lspServerSchema,
  lspSettingsChangeSchema,
  lspSettingsTargetSchema,
  lspStatusSchema,
  type AppSettings,
  type LspSettingsChange,
  type LspSettingsFailure,
} from "@lcode/shared";
import { acquireFileLock, withFileLock } from "@lcode/shared/node";
import {
  getUserCliConfigPath,
  resolveCliDataBaseDir,
} from "#src/domains/extensions/plugins/pluginConfigDiscovery.js";
import {
  readConfigDocument,
  updateConfigDocument,
} from "#src/domains/extensions/remote-sync/configDocument.js";
import type { ISettingService } from "./setting.js";
import { cargoManifestPath, listCargoManifests, prepareCargo } from "./lspCargo.js";
import { installLspPackage, managedPack, type PackageInstaller } from "./lspPackages.js";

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

type SettingsMethods = Required<Pick<ISettingService, "getLspSettings" | "updateLspSettings">>;

function serverRevision(config: z.infer<typeof userConfig>) {
  return createHash("sha256")
    .update(JSON.stringify(config.servers ?? null))
    .digest("hex");
}

function automaticRust(config: z.infer<typeof userConfig>) {
  return config.enabled && !config.servers && !config.disabledServers?.includes("rust-analyzer");
}

async function fetchCargo(
  path: string,
  { root, manifest }: Extract<LspSettingsChange, { kind: "fetchCargo" }>,
  checkRoot: () => Promise<void>,
  prepare: typeof prepareCargo,
): Promise<void | LspSettingsFailure> {
  async function allowed(current: Record<string, unknown>) {
    const config = readLsp(current);
    return automaticRust(config) && (await matchingRoots(config.trustedRoots, root)).includes(true);
  }
  async function verifiedFile(current: Record<string, unknown>) {
    if (!(await allowed(current))) return;
    try {
      await checkRoot();
    } catch {
      return;
    }
    return cargoManifestPath(root, manifest);
  }
  let failure: LspSettingsFailure = "conflict";
  try {
    await checkRoot();
    if (!(await allowed(await readConfigDocument(path)))) return "conflict";
    const key = createHash("sha256").update(pathKey(root)).digest("hex");
    const release = await acquireFileLock(`${path}.cargo-${key}`, [], 0, 0, {
      reclaimDeadOwners: true,
    });
    try {
      if (!(await listCargoManifests(root)).includes(manifest)) return "conflict";
      const run = await prepare(root).catch(() => undefined);
      if (!run) return "cargoFetchFailed";
      // 只在配置锁内复核并启动，网络等待不持有配置锁，允许用户随时撤权。
      const started = await withFileLock(path, async () => {
        const file = await verifiedFile(await readConfigDocument(path));
        if (!file) return;
        return { completion: run(file).catch(() => false) };
      });
      if (!started) return "conflict";
      if (!(await started.completion)) return "cargoFetchFailed";
      failure = "reloadFailed";
      const written = await updateConfigDocument(path, async (current) => {
        if (!(await verifiedFile(current))) return;
        return { ...current, lspReloadToken: randomUUID() };
      });
      if (!written) return "conflict";
    } finally {
      await release();
    }
  } catch (error) {
    return failure !== "reloadFailed" && isLCodeFileLockTimeoutError(error) ? "busy" : failure;
  }
}

/** 只装配在本地桌面设置 attachment，不向通用 SettingService 或 Agent 工具注册。 */
export function createLspSettings(
  getSettings: () => Promise<AppSettings>,
  inspect: (root: string, dataBaseDir: string) => Promise<unknown>,
  install: PackageInstaller = installLspPackage,
  prepare: typeof prepareCargo = prepareCargo,
): SettingsMethods {
  async function localRoot(workspacePath: string) {
    if (!isAbsolute(workspacePath) || !isAbsolute(getUserCliConfigPath())) {
      throw new Error("Invalid LSP target");
    }
    const settings = await getSettings();
    const matches = (path: string) => pathKey(path) === pathKey(workspacePath);
    const known =
      settings.lastWorkspaceSession?.some(
        (entry) => entry.kind === "local" && matches(entry.workspacePath),
      ) ||
      settings.localProjects.some(
        (project) => !project.archivedAt && matches(project.primaryFolderPath),
      ) ||
      settings.recentProjects.some(matches);
    if (!known) throw new Error("Unknown local workspace");
    const root = await realpath(workspacePath);
    if (!(await stat(root)).isDirectory()) throw new Error("Invalid workspace directory");
    return root;
  }

  return {
    async getLspSettings(target) {
      const { workspacePath } = lspSettingsTargetSchema.parse(target);
      const root = await localRoot(workspacePath);
      const path = getUserCliConfigPath();
      const initial = readLsp(await readConfigDocument(path));
      const discovery = await inspect(root, resolveCliDataBaseDir())
        .then((result) => lspStatusSchema.parse(result))
        .catch(() => null);
      // CLI 探测期间可能撤权或切换目标，不能用旧授权枚举工程文件。
      if ((await localRoot(workspacePath)) !== root || getUserCliConfigPath() !== path)
        throw new Error("Workspace changed");
      const config = readLsp(await readConfigDocument(path));
      const matches = await matchingRoots(config.trustedRoots, root);
      const trusted = matches.includes(true);
      const source = config.servers === undefined ? "automatic" : "explicit";
      const current =
        discovery &&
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
                return { ...server, managed: await managedPack(base, id.data) };
              }),
            )
          : null;
      const cargoManifests = trusted && automaticRust(config) ? await listCargoManifests(root) : [];
      return {
        root,
        trusted,
        ...(cargoManifests.length ? { cargoManifests } : {}),
        enabled: config.enabled,
        source,
        ...(source === "explicit" ? { revision: serverRevision(config) } : {}),
        servers,
      };
    },
    async updateLspSettings(request) {
      const parsed = lspSettingsChangeSchema.safeParse(request);
      if (!parsed.success) {
        if (request?.kind === "fetchCargo") return "conflict";
        throw parsed.error;
      }
      const change = parsed.data;
      const { workspacePath, root, kind } = change;
      const path = getUserCliConfigPath();
      if (!isAbsolute(path)) {
        if (kind === "fetchCargo") return "conflict";
        throw new Error("Invalid user configuration directory");
      }
      const checkRoot = async () => {
        if ((await localRoot(workspacePath)) !== root || getUserCliConfigPath() !== path)
          throw new Error("Workspace changed");
      };
      if (kind === "fetchCargo") return fetchCargo(path, change, checkRoot, prepare);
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
        });
      }
      let conflict = false;
      await updateConfigDocument(path, async (current) => {
        const config = readLsp(current);
        await checkRoot();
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
    },
  };
}
