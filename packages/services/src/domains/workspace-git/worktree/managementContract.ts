import type {
  WorktreeManagementSettings,
  WorktreeCleanupResult,
  WorktreeExecutionBinding,
  WorktreeCleanupRequest,
  WorktreeCleanupPlan,
  WorktreeCreateRequest,
  WorktreeAttachRequest,
  WorktreeCreationOptions,
} from "@lcode/shared";

/** 同一 WorktreeService 的设置/目录合同，不创建第二个状态 owner。 */
export interface WorktreeManagement {
  getManagementSettings(
    scope?: import("./preparationContract.js").WorktreeScope,
  ): Promise<WorktreeManagementSettings>;
  updateManagementSettings(
    patch: Partial<WorktreeManagementSettings>,
    scope?: import("./preparationContract.js").WorktreeScope,
  ): Promise<WorktreeManagementSettings>;
  rename(params: { bindingId: string; displayName: string }): Promise<WorktreeExecutionBinding>;
  cleanup(params?: WorktreeCleanupRequest): Promise<WorktreeCleanupResult>;
  previewCleanup(params: WorktreeCleanupRequest): Promise<WorktreeCleanupPlan>;
  setProtection(params: {
    bindingId: string;
    protected: boolean;
  }): Promise<WorktreeExecutionBinding>;
  getCreationOptions(
    scope: import("./preparationContract.js").WorktreeScope,
  ): Promise<WorktreeCreationOptions>;
  createWorkspace(params: WorktreeCreateRequest): Promise<WorktreeExecutionBinding>;
  attachWorkspace(params: WorktreeAttachRequest): Promise<WorktreeExecutionBinding>;
  detachMissingWorkspace(
    params: import("./preparationContract.js").WorktreeScope & {
      bindingId: string;
      checkoutPath: string;
      branch: string;
      deleteHistory: true;
    },
  ): Promise<WorktreeExecutionBinding>;
}
