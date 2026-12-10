/**
 * Shared Hooks barrel export
 *
 * 核心服务与平台操作的通用注入 Hooks 统一从此导出。
 * 组件应通过 hooks 访问服务，不再直接使用 services.* 或 window.lcode.*。
 */

export { ServiceProvider, useServices } from "./useServices.js";
export { useBaseWorkspaceServices, useWorkspaceServices } from "./useWorkspaceServices.js";
export { PlatformProvider, usePlatform } from "./usePlatform.js";
export { useSettings } from "./useSettingService.js";
export { useCredentials } from "./useCredentials.js";
