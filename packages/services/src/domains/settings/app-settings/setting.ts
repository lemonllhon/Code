import type {
  AppSettings,
  LspSettingsFailure,
  LspSettingsChange,
  LspSettingsSnapshot,
  LspSettingsTarget,
  LspWorkspaceStatus,
  ProjectMutationRequest,
  ProjectMutationResult,
  StartupAnimationUpdate,
  StartupAnimationUpdateResult,
} from "@lcode/shared";
import { ServiceChannels } from "@lcode/shared";
import type { Event } from "@lcode/rpc";
import { createServiceDescriptor } from "#src/di/descriptors.js";

export interface ISettingService {
  /** 仅由桌面本地 attachment 提供。不能通过 AppSettings.update 提交。 */
  getLspSettings?(target: LspSettingsTarget): Promise<LspSettingsSnapshot>;
  getLspWorkspaceStatuses?(request: { workspacePaths: string[] }): Promise<LspWorkspaceStatus[]>;
  onDynamicLspWorkspaceStatusesChanged?(): Event<void>;
  notifyLspWorkspaceActivated?(target: LspSettingsTarget): Promise<void>;
  updateLspSettings?(request: LspSettingsChange): Promise<void | LspSettingsFailure>;
  /** 新设备配置由 profile 设置 owner 原子提交；旧 Host 缺失时调用方明确提示升级。 */
  mutateRemoteDevice?(
    request: import("@lcode/shared").RemoteDeviceMutationRequest,
  ): Promise<import("@lcode/shared").RemoteDeviceMutationResult>;
  get(): Promise<AppSettings>;
  mutateProject(request: ProjectMutationRequest): Promise<ProjectMutationResult>;
  updateStartupAnimation(request: StartupAnimationUpdate): Promise<StartupAnimationUpdateResult>;
  update(
    patch: Partial<AppSettings>,
    expectedAccountSettings?: Pick<
      AppSettings,
      "providerFamilyDomain" | "providerFamilyConnectionSelections"
    >,
  ): Promise<void>;
  /** Snapshot the full .lcode root (including SQLite/WAL data and artifacts) to an unused target, then persist for restart. */
  updateDataBaseDir(newDir: string | undefined): Promise<void>;
}

export const ISettingService = createServiceDescriptor<ISettingService>(ServiceChannels.Setting);
