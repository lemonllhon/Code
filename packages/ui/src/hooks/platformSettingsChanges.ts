import type { IPlatformService } from "@lcode/shared";

type SettingsPlatform = Pick<IPlatformService, "onSettingsChanged">;
interface SettingsSource {
  references: number;
  refresh: () => void;
}
interface SettingsObserver {
  sources: Map<object, SettingsSource>;
  dispose: () => void;
}
const observers = new WeakMap<SettingsPlatform, SettingsObserver>();

/** 只共享通知连接；设置快照和读取中的请求仍由原 SettingsStore 按服务身份拥有。 */
export function subscribePlatformSettingsChanges(
  platform: SettingsPlatform,
  source: object | undefined,
  refresh: () => void,
): () => void {
  if (!platform.onSettingsChanged || !source) return () => {};
  const existing = observers.get(platform);
  const observer = existing ?? { sources: new Map<object, SettingsSource>(), dispose: () => {} };
  const entry = observer.sources.get(source) ?? { references: 0, refresh };
  entry.references++;
  observer.sources.set(source, entry);
  if (!existing) {
    // 每个 hook 单独订阅曾触发第 11 个 IPC listener 警告；同源通知也重复读回。
    // 按平台共享一条通知，再按 SettingService 身份分发，不混合本地和远端快照。
    observer.dispose = platform.onSettingsChanged(() => {
      for (const entry of observer.sources.values()) entry.refresh();
    });
    observers.set(platform, observer);
  }
  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    entry.references--;
    if (entry.references === 0) observer.sources.delete(source);
    if (observer.sources.size === 0) {
      observer.dispose();
      observers.delete(platform);
    }
  };
}
