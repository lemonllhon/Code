import type { Locale, ResourceUsageSnapshot } from "../../protocol/ipc/protocol.js";
import type { StorageManagementBridge } from "../settings/storage.js";

/** 资源管理器独立窗口只读消费应用语言，不持有语言偏好或 Settings Service。 */
export interface ResourceManagerBridge {
  getApplicationLocale: () => Promise<Locale>;
  onApplicationLocaleChanged: (listener: (locale: Locale) => void) => () => void;
  getSnapshot: () => Promise<ResourceUsageSnapshot>;
  setSamplingActive: (active: boolean) => void;
  storage?: StorageManagementBridge;
}
