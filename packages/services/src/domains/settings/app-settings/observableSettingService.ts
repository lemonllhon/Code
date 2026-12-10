import type { AppSettings } from "@lcode/shared";
import type { ISettingService } from "./setting.js";

interface SettingServiceUpdatedEvent {
  readonly keys: readonly (keyof AppSettings)[];
}

interface ObservableSettingService extends ISettingService {
  onDidUpdate(listener: (event: SettingServiceUpdatedEvent) => void): () => void;
}

/**
 * 为 Host 内的设置服务增加提交后通知，不扩大 Setting RPC 契约。
 * 底层 update 失败时不会发布事件。
 */
export function createObservableSettingService(base: ISettingService): ObservableSettingService {
  const listeners = new Set<(event: SettingServiceUpdatedEvent) => void>();
  return {
    ...base,
    ...(base.mutateRemoteDevice
      ? {
          async mutateRemoteDevice(request: import("@lcode/shared").RemoteDeviceMutationRequest) {
            const result = await base.mutateRemoteDevice!(request);
            if (result.status === "applied")
              for (const listener of listeners)
                listener(Object.freeze({ keys: Object.freeze(["remoteDevices"] as const) }));
            return result;
          },
        }
      : {}),
    onDidUpdate(listener): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async mutateProject(request) {
      const result = await base.mutateProject(request);
      if (result.status === "applied") {
        const keys = Object.freeze(["localProjects", "projectDefinitions"] as const);
        for (const listener of listeners) listener(Object.freeze({ keys }));
      }
      return result;
    },
    async updateStartupAnimation(request) {
      const result = await base.updateStartupAnimation(request);
      if (result.status === "applied") {
        const keys = Object.freeze(["desktopStartupAnimation"] as const);
        for (const listener of listeners) listener(Object.freeze({ keys }));
      }
      return result;
    },
    async update(patch, expectedAccountSettings): Promise<void> {
      if (expectedAccountSettings) await base.update(patch, expectedAccountSettings);
      else await base.update(patch);
      const keys = Object.freeze(Object.keys(patch) as (keyof AppSettings)[]);
      if (keys.length === 0) return;
      const event = Object.freeze({ keys });
      for (const listener of listeners) listener(event);
    },
  };
}
