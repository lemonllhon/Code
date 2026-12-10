/**
 * Hooks barrel export
 *
 * 所有服务和平台操作的 hooks 统一从此导出。
 * 组件应通过 hooks 访问服务，不再直接使用 services.* 或 window.lcode.*。
 */

// 服务上下文
export { ServiceProvider, useServices } from "./useServices.js";
export { useBaseWorkspaceServices, useWorkspaceServices } from "./useWorkspaceServices.js";

// 平台操作上下文
export { PlatformProvider, usePlatform } from "./usePlatform.js";

// 设置服务
export { useSettings } from "./useSettingService.js";

// 凭据服务
export { useCredentials } from "./useCredentials.js";

// Git pane
export { useGitAutoRefresh } from "./useGitAutoRefresh.js";
export { useGitRepository } from "./useGitRepository.js";
