import type { AgentRuntimeConfig } from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  isFileSystemPortError,
  traceContextToLogContext,
  type FileSystemPort,
  type TraceContext,
} from "@lcode/contracts";
import { isMemoryStoragePermissionError } from "@lcode/shared/node";
import { ensureMemoryDirectoryExists } from "../../memory/directory.js";
import { resolveProjectMemoryRoot } from "../../memory/project-root.js";

export function resolveEnabledProjectMemoryRoot(
  config: AgentRuntimeConfig,
  workspacePath: string,
): string | undefined {
  const memory = config.memory;
  if (!memory?.enabled || memory.use === false || !memory.cliStorageRoot) return undefined;
  if (!isMainMemoryTaskType(config.taskType)) return undefined;

  return resolveProjectMemoryRoot({
    cliStorageRoot: memory.cliStorageRoot,
    workspaceIdentity: memory.workspaceIdentity,
    workspacePath,
    storageLocation: memory.storageLocation,
  });
}

// 工具可在上下文建立前预检。准备后只能使用实际登记的根，包括权限受限时的空结果。
export function runtimeProjectMemoryRoot(
  runtime: AgentRuntimeInternal,
  workspacePath: string = runtime.workspaceRoot,
): string | undefined {
  return runtime.memoryRootPreparation
    ? runtime.memoryRoot
    : resolveEnabledProjectMemoryRoot(runtime.config, workspacePath);
}

export async function prepareRuntimeProjectMemory(
  runtime: AgentRuntimeInternal,
  fs: FileSystemPort,
  preferredRoot: string,
  traceContext: TraceContext,
): Promise<string | undefined> {
  const memory = runtime.config.memory!;
  const storageLocation = memory.storageLocation ?? "profile";
  const scope = {
    cliStorageRoot: memory.cliStorageRoot!,
    workspacePath: runtime.workspaceRoot,
    workspaceIdentity: memory.workspaceIdentity,
  };
  let root = preferredRoot;
  try {
    if (fs.projectMemory?.prepareStorage) {
      const prepared = await fs.projectMemory.prepareStorage({
        ...scope,
        storageLocation,
        storageRevision: memory.storageRevision,
      });
      // 端口只能在同一项目内回退，不能借权限失败把本机私有记忆移入仓库。
      if (prepared.effectiveLocation !== undefined) {
        if (storageLocation !== "workspace" || prepared.effectiveLocation !== "profile")
          throw new Error("Memory storage preparation returned an unsupported location");
        root = resolveProjectMemoryRoot({ ...scope, storageLocation: "profile" });
      }
      if (prepared.rootDir !== root)
        throw new Error("Memory storage preparation returned a different scope");
    } else if (storageLocation === "workspace") {
      throw new Error(
        "Project-local memory storage requires the governed storage preparation capability",
      );
    }
    await ensureMemoryDirectoryExists(fs, root, traceContext, runtime.logger);
    await fs.projectMemory?.registerRoot(root);
    if (root !== preferredRoot)
      runtime.logger?.warn("Using profile storage for Project Memory", {
        ...traceContextToLogContext(traceContext),
        event: "memory.storage.fallback",
        module: "core.runtime",
        storageLocation,
        effectiveLocation: "profile",
      });
    return root;
  } catch (error) {
    // 目录权限不足只暂停当前会话的项目记忆。身份、链接、锁、记录损坏等校验错误仍必须报告。
    const cause =
      isFileSystemPortError(error) &&
      (error.code === "permission_denied" || error.code === "io_error")
        ? error.cause
        : error;
    if (!isMemoryStoragePermissionError(cause)) throw error;
    runtime.logger?.warn("Project Memory is unavailable for this session", {
      ...traceContextToLogContext(traceContext),
      event: "memory.storage.unavailable",
      module: "core.runtime",
      storageLocation,
      reason: "permission_denied",
    });
    return undefined;
  }
}

function isMainMemoryTaskType(taskType: AgentRuntimeConfig["taskType"]): boolean {
  return (
    taskType === undefined ||
    taskType === "interactive" ||
    taskType === "fork" ||
    taskType === "selection_side_chat" ||
    taskType === "workflow_parent"
  );
}
