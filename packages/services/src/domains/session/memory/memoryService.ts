import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { isRemoteWorkspaceIdentity } from "@lcode/shared";
import {
  readPreparedMemoryLocation,
  resolveProjectMemoryRoot,
  withFileLock,
} from "@lcode/shared/node";
import type { ISettingService } from "#src/domains/settings/app-settings/setting.js";
import type { IMemoryService, ProjectMemoryWorkspaceSummary } from "./memory.js";
import { readProjectMemoryFileFromStableHandle } from "./projectMemoryStableRead.js";
import {
  isMemoryNotFound,
  isUnavailableMemoryPath,
  listMemoryFiles,
  requireMemoryDirectoryChain,
  requireMemoryFile,
} from "./projectMemoryCatalog.js";
import { getLCodeDataRootDir } from "#src/foundation/paths.js";
import {
  listLocalMemoryWorkspaces,
  prepareLocalMemoryStorage,
  type MemoryWorktreeService,
} from "./localMemoryWorkspaces.js";
import {
  readWorkspaceMemoryGovernance,
  rejectWorkspaceMemoryEntry,
  removeWorkspaceRejectedMemory,
  setWorkspaceMemoryFileLocked,
  undoWorkspaceLastConsolidation,
} from "./memoryGovernance.js";

interface MemoryServiceOptions {
  settingService?: Pick<ISettingService, "get" | "update">;
  worktreeService?: MemoryWorktreeService;
}
interface MemoryScope {
  id: string;
  label: string;
  memoryRoot: string;
  storageLocation: "profile" | "workspace";
}

function cliStorageRoot(): string {
  return join(getLCodeDataRootDir(), "cli");
}

function isLocalWorkspacePath(path: string): boolean {
  return (
    isAbsolute(path) &&
    !/^[\\/]{2}/u.test(path) &&
    (process.platform !== "win32" || /^[A-Za-z]:[\\/]/u.test(path))
  );
}

export function createMemoryService(options: MemoryServiceOptions = {}): IMemoryService {
  async function scopes(): Promise<MemoryScope[]> {
    const result: MemoryScope[] = [];
    const workspaces = options.settingService
      ? await listLocalMemoryWorkspaces(await options.settingService.get(), options.worktreeService)
      : [];
    const profileLabels = new Map<string, string>();
    const workspaceLabels = new Map<string, string>();
    const workspacePaths = new Map<string, string>();
    for (const workspace of workspaces) {
      const input = {
        cliStorageRoot: cliStorageRoot(),
        workspacePath: workspace.workspacePath,
        workspaceIdentity: workspace.workspaceIdentity,
      };
      profileLabels.set(resolveProjectMemoryRoot(input), workspace.label);
      workspaceLabels.set(
        resolveProjectMemoryRoot({ ...input, storageLocation: "workspace" }),
        workspace.label,
      );
      workspacePaths.set(workspace.workspacePath, workspace.label);
    }
    const projects = join(cliStorageRoot(), "memories", "projects");
    try {
      await requireMemoryDirectoryChain(projects);
      for (const entry of await readdir(projects, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const memoryRoot = join(projects, entry.name, "memory");
        try {
          const stat = await lstat(memoryRoot);
          if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
        } catch (error) {
          if (isUnavailableMemoryPath(error)) continue;
          throw error;
        }
        result.push({
          id: entry.name,
          label: profileLabels.get(memoryRoot) ?? entry.name.replace(/-[a-f0-9]{16}$/iu, ""),
          memoryRoot,
          storageLocation: "profile",
        });
      }
    } catch (error) {
      if (!isUnavailableMemoryPath(error)) throw error;
    }
    if (options.settingService) {
      for (const [workspacePath, label] of workspacePaths) {
        const profile = resolveProjectMemoryRoot({
          cliStorageRoot: cliStorageRoot(),
          workspacePath,
        });
        result.push({
          id: `workspace:${basename(dirname(profile))}`,
          label,
          memoryRoot: resolveProjectMemoryRoot({
            cliStorageRoot: cliStorageRoot(),
            workspacePath,
            storageLocation: "workspace",
          }),
          storageLocation: "workspace",
        });
        const identitiesRoot = join(workspacePath, ".lcode", "memories");
        try {
          await requireMemoryDirectoryChain(identitiesRoot);
          const entries = await readdir(identitiesRoot, { withFileTypes: true });
          if (entries.length > 256)
            throw new Error("Project Memory identity catalog exceeds limit");
          // opaque 本地 identity 的 hash 由共享 resolver 产生；这里只枚举已存在的隔离根。
          for (const entry of entries) {
            if (
              !entry.isDirectory() ||
              entry.isSymbolicLink() ||
              !/^[a-f0-9]{16}$/u.test(entry.name)
            )
              continue;
            result.push({
              id: `workspace:${basename(dirname(profile))}:${entry.name}`,
              label:
                workspaceLabels.get(join(identitiesRoot, entry.name, "memory")) ??
                `${label} (${entry.name.slice(0, 8)})`,
              memoryRoot: join(identitiesRoot, entry.name, "memory"),
              storageLocation: "workspace",
            });
          }
        } catch (error) {
          if (!isUnavailableMemoryPath(error)) throw error;
        }
      }
    }
    return result;
  }

  return {
    async listProjectMemories(): Promise<ProjectMemoryWorkspaceSummary[]> {
      const result: ProjectMemoryWorkspaceSummary[] = [];
      for (const scope of await scopes()) {
        const files = await listMemoryFiles(scope.memoryRoot);
        if (files.length)
          result.push({
            ...scope,
            files,
            updatedAt: Math.max(...files.map((file) => file.updatedAt)),
          });
      }
      return result.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id, "en"));
    },
    async readProjectMemoryFile(params) {
      const scope = (await scopes()).find((candidate) => candidate.id === params.workspaceId);
      if (!scope) throw new Error("Unknown local Project Memory workspace");
      const filePath = await requireMemoryFile(scope.memoryRoot, params.fileName);
      return readProjectMemoryFileFromStableHandle({
        fileName: params.fileName,
        filePath,
        validatePath: async () => {
          await requireMemoryFile(scope.memoryRoot, params.fileName);
        },
      });
    },
    async readWorkspaceMemoryFile(params) {
      const workspacePath = params.workspacePath.trim();
      const workspaceIdentity = params.workspaceIdentity?.trim() || undefined;
      if (!workspacePath || !isLocalWorkspacePath(workspacePath)) {
        throw new Error("Project Memory workspace path must be a local absolute path");
      }
      if (workspaceIdentity && isRemoteWorkspaceIdentity(workspaceIdentity)) {
        throw new Error("Remote Project Memory workspace cannot be read from local MemoryService");
      }
      const settings = options.settingService ? await options.settingService.get() : undefined;
      const input = {
        cliStorageRoot: cliStorageRoot(),
        workspacePath: resolve(workspacePath),
        workspaceIdentity,
        storageLocation: settings?.memoryStorageLocation ?? "profile",
        storageRevision: settings?.memoryStorageRevision ?? 0,
      };
      // 只读预览不能触发迁移。回退期间优先读取同一身份和偏好版本已准备的根，避免同名旧文件遮住当前记忆。
      const prepared = await readPreparedMemoryLocation(input).catch((error: unknown) => {
        if (!isUnavailableMemoryPath(error)) throw error;
        return undefined;
      });
      const preferred = prepared ?? input.storageLocation;
      const candidates: ReadonlyArray<"profile" | "workspace"> =
        preferred === "workspace" ? ["workspace", "profile"] : ["profile", "workspace"];
      let unavailableError: unknown;
      for (const storageLocation of candidates) {
        const memoryRoot = resolveProjectMemoryRoot({ ...input, storageLocation });
        try {
          const filePath = await requireMemoryFile(memoryRoot, params.fileName);
          return await readProjectMemoryFileFromStableHandle({
            fileName: params.fileName,
            filePath,
            validatePath: async () => {
              await requireMemoryFile(memoryRoot, params.fileName);
            },
          });
        } catch (error) {
          if (!isUnavailableMemoryPath(error)) throw error;
          if (!unavailableError || isMemoryNotFound(unavailableError)) unavailableError = error;
        }
      }
      throw unavailableError ?? new Error("Project Memory file not found");
    },
    async getWorkspaceGovernance(params) {
      const scope = (await scopes()).find((candidate) => candidate.id === params.workspaceId);
      if (!scope) throw new Error("Unknown local Project Memory workspace");
      return readWorkspaceMemoryGovernance(scope.memoryRoot);
    },
    async setMemoryLocked(params) {
      const scope = (await scopes()).find((candidate) => candidate.id === params.workspaceId);
      if (!scope) throw new Error("Unknown local Project Memory workspace");
      return setWorkspaceMemoryFileLocked(scope.memoryRoot, params.fileName, params.locked);
    },
    async rejectMemoryEntry(params) {
      const scope = (await scopes()).find((candidate) => candidate.id === params.workspaceId);
      if (!scope) throw new Error("Unknown local Project Memory workspace");
      return rejectWorkspaceMemoryEntry(scope.memoryRoot, {
        text: params.text,
        fileName: params.fileName,
      });
    },
    async removeRejectedMemory(params) {
      const scope = (await scopes()).find((candidate) => candidate.id === params.workspaceId);
      if (!scope) throw new Error("Unknown local Project Memory workspace");
      return removeWorkspaceRejectedMemory(scope.memoryRoot, params.id);
    },
    async undoLastConsolidation(params) {
      const scope = (await scopes()).find((candidate) => candidate.id === params.workspaceId);
      if (!scope) throw new Error("Unknown local Project Memory workspace");
      return undoWorkspaceLastConsolidation(scope.memoryRoot);
    },
    async changeStorageLocation({ location }) {
      if (location !== "profile" && location !== "workspace")
        throw new Error("Invalid Project Memory storage location");
      const settingService = options.settingService;
      if (!settingService) throw new Error("Project Memory storage settings are unavailable");
      // 多窗口切换共用命令锁；复制和 settings 提交有顺序，不能先广播新位置再复制文件。
      return withFileLock(join(getLCodeDataRootDir(), "memory-storage-settings"), async () => {
        const settings = await settingService.get();
        const previousStorageLocation = settings.memoryStorageLocation ?? "profile";
        // 旧 Runtime 可能晚于切换才初始化；位置与单调版本一起提交，阻止旧偏好回退迁移标记。
        // 设置写失败仍读取原版本，因此重试复用同一下一版本并补齐旧位置的新文件。
        const storageRevision =
          (settings.memoryStorageRevision ?? 0) + (location === previousStorageLocation ? 0 : 1);
        if (!Number.isSafeInteger(storageRevision) || storageRevision < 0)
          throw new Error("Project Memory storage revision is exhausted or invalid");
        let copiedCount = 0;
        let conflictCount = 0;
        let fallbackCount = 0;
        let unavailableCount = 0;
        for (const workspace of await listLocalMemoryWorkspaces(
          settings,
          options.worktreeService,
        )) {
          const result = await prepareLocalMemoryStorage(
            workspace,
            {
              workspacePath: workspace.workspacePath,
              workspaceIdentity: workspace.workspaceIdentity,
              cliStorageRoot: cliStorageRoot(),
              storageLocation: location,
              storageRevision,
              previousStorageLocation,
            },
            options.worktreeService,
          );
          if (!result) {
            unavailableCount++;
            continue;
          }
          if (result.effectiveLocation && result.effectiveLocation !== location) fallbackCount++;
          copiedCount += result.copiedCount;
          conflictCount += result.conflictCount;
        }
        await settingService.update({
          memoryStorageLocation: location,
          memoryStorageRevision: storageRevision,
        });
        return {
          location,
          copiedCount,
          conflictCount,
          ...(fallbackCount ? { fallbackCount } : {}),
          ...(unavailableCount ? { unavailableCount } : {}),
        };
      });
    },
  };
}
