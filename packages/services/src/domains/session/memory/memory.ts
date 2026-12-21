import {
  ServiceChannels,
  type ProjectMemoryGovernanceSnapshot,
  type ProjectMemoryRejectedEntry,
  type ProjectMemoryUndoConsolidationResult,
} from "@lcode/shared";
import { createServiceDescriptor } from "#src/di/descriptors.js";

export const PROJECT_MEMORY_PREVIEW_LIMIT_EXCEEDED_ERROR_CODE =
  "PROJECT_MEMORY_PREVIEW_LIMIT_EXCEEDED";
export const PROJECT_MEMORY_FILE_CHANGED_ERROR_CODE = "PROJECT_MEMORY_FILE_CHANGED";

export interface ProjectMemoryFileSummary {
  name: string;
  /** 已由 MemoryService 校验并限制在本地 Project Memory 根目录内的实际路径。 */
  path: string;
  kind: "index" | "item";
  size: number;
  updatedAt: number;
}

export interface ProjectMemoryWorkspaceSummary {
  id: string;
  label: string;
  updatedAt: number;
  files: ProjectMemoryFileSummary[];
  storageLocation?: "profile" | "workspace";
  memoryRoot?: string;
}

export interface IMemoryService {
  /** 列出本机 profile 与已知本地项目/工作树中的记忆；目录浏览不触发迁移。 */
  listProjectMemories(): Promise<ProjectMemoryWorkspaceSummary[]>;

  /** 逐项目准备可用记忆根并保留源文件，SettingService 仅提交首选位置。 */
  changeStorageLocation(params: { location: "profile" | "workspace" }): Promise<{
    location: "profile" | "workspace";
    copiedCount: number;
    conflictCount: number;
    /** 因权限限制而改用备用位置的项目数。 */
    fallbackCount?: number;
    /** 本次没有可用记忆位置的项目数。 */
    unavailableCount?: number;
  }>;

  /** 原样读取一个 Project Memory Markdown 文件。 */
  readProjectMemoryFile(params: {
    workspaceId: string;
    fileName: string;
  }): Promise<{ content: string; updatedAt: number }>;

  /** 按本地工作区（路径与可选 identity）精确读取一条 Project Memory Markdown 文件。 */
  readWorkspaceMemoryFile?(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    fileName: string;
  }): Promise<{ content: string; updatedAt: number }>;

  /** 读取当前工作区的记忆治理状态（锁定列表、作用域拒绝账本、上次整理与 7/30 天真实召回统计）。 */
  getWorkspaceGovernance?(params: {
    workspaceId: string;
  }): Promise<ProjectMemoryGovernanceSnapshot>;

  /** 锁定或解锁指定记忆文件，防止自动复盘或整理覆写/退役。 */
  setMemoryLocked?(params: {
    workspaceId: string;
    fileName: string;
    locked: boolean;
  }): Promise<{ lockedFiles: string[] }>;

  /** 将指定记忆正文加入当前工作区作用域拒绝账本（防回弹复述拦截）。 */
  rejectMemoryEntry?(params: {
    workspaceId: string;
    text: string;
    fileName?: string;
  }): Promise<{ rejected: ProjectMemoryRejectedEntry[] }>;

  /** 从当前工作区拒绝账本中移除指定条目。 */
  removeRejectedMemory?(params: {
    workspaceId: string;
    id: string;
  }): Promise<{ rejected: ProjectMemoryRejectedEntry[] }>;

  /** 一键撤销最近一次自动整理/复盘批处理（跳过用户已修改或已锁定文件）。 */
  undoLastConsolidation?(params: {
    workspaceId: string;
  }): Promise<ProjectMemoryUndoConsolidationResult>;
}

export const IMemoryService = createServiceDescriptor<IMemoryService>(ServiceChannels.Memory);
