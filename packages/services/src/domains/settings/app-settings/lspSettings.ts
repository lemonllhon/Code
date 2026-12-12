import { realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import {
  lspServerSchema,
  lspSettingsChangeSchema,
  lspSettingsTargetSchema,
  lspStatusSchema,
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

const userConfig = z.strictObject({
  enabled: z.boolean(),
  trustedRoots: z.array(z.string().refine(isAbsolute)).max(512),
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

/** 只装配在本地桌面设置 attachment，不向通用 SettingService 或 Agent 工具注册。 */
export function createLspSettings(
  getSettings: () => Promise<AppSettings>,
  inspect: (root: string, dataBaseDir: string) => Promise<unknown>,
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
      const config = readLsp(await readConfigDocument(getUserCliConfigPath()));
      const [matches, discovery] = await Promise.all([
        matchingRoots(config.trustedRoots, root),
        inspect(root, resolveCliDataBaseDir())
          .then((result) => lspStatusSchema.parse(result))
          .catch(() => null),
      ]);
      const trusted = matches.includes(true);
      const source = config.servers === undefined ? "automatic" : "explicit";
      const current =
        discovery &&
        discovery.root === root &&
        discovery.trusted === trusted &&
        discovery.enabled === config.enabled &&
        discovery.source === source;
      return {
        root,
        trusted,
        enabled: config.enabled,
        source,
        servers: current ? discovery.servers : null,
      };
    },
    async updateLspSettings(request) {
      const { workspacePath, root, kind, value } = lspSettingsChangeSchema.parse(request);
      const path = getUserCliConfigPath();
      if (!isAbsolute(path)) throw new Error("Invalid user configuration directory");
      await updateConfigDocument(path, async (current) => {
        const config = readLsp(current);
        if ((await localRoot(workspacePath)) !== root) throw new Error("Workspace changed");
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
    },
  };
}
