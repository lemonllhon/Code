import type { RuntimeEnvironmentBindingReference, WorktreeExecutionBinding } from "@lcode/shared";
import type { WorktreeOwnedBindings } from "./ownedBindingContract.js";

/** Host 注入；工作集锁先于 alias/binding 锁，不接受公开请求提供 owner。 */
export interface WorktreeMemberReuse {
  admit(
    request: import("./preparationContract.js").WorktreePrepareRequest,
    binding: WorktreeExecutionBinding,
    register: () => Promise<WorktreeExecutionBinding>,
  ): Promise<WorktreeExecutionBinding>;
  assert(binding: WorktreeExecutionBinding): Promise<void>;
}

/** 可信 Host 组合根使用；公开 RPC 必须经 createPublicWorktreeService 白名单。 */
export interface WorktreeHostActions extends WorktreeOwnedBindings {
  /** 记忆存储发现由本机 owner 返回实际绑定，公开 RPC 仍按精确身份查找。 */
  discoverLocalBindings(paths: readonly string[]): Promise<WorktreeExecutionBinding[]>;
  assertExecutionAdmission(scope: import("./preparationContract.js").WorktreeScope): Promise<void>;
  /** 仅校验本 Host 的物理监听句柄，不改变执行身份隔离或提供 RPC 入口。 */
  assertFileWatchAdmission(path: string): Promise<void>;
  upgradeRuntimeEnvironment(params: {
    bindingId: string;
    requestId: string;
    expectedEnvironmentRef: RuntimeEnvironmentBindingReference;
    cancel?: boolean;
  }): Promise<WorktreeExecutionBinding>;
}
