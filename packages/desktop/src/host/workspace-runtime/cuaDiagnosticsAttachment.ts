import {
  ICuaPermissionService,
  type ServiceCollection,
  type LCodeAgentV4ClientMode,
} from "@lcode/services";

export function attachCuaDiagnostics(
  overrides: Map<string, unknown>,
  services: ServiceCollection,
  mode: LCodeAgentV4ClientMode,
  kind: "local" | "remote",
) {
  const service = services.getOptional(ICuaPermissionService);
  const channel = ICuaPermissionService.channelName;
  // 手机和远程连接可能与桌面复用同一 Host，路径不能证明调用者在本地。
  if (!service || mode !== "desktop-continuous" || kind !== "local") {
    overrides.set(channel, Object.create(null));
    return () => {};
  }
  let pending: { id: string; key: string; cancel: () => Promise<void> } | undefined;
  let disposed = false;
  const attachment: ICuaPermissionService = {
    getStatus: service.getStatus.bind(service),
    restartHelper: service.restartHelper.bind(service),
    testWindowRead: service.testWindowRead.bind(service),
    async testInput(path, key, id, locale) {
      if (disposed || pending || (key != null && typeof key !== "string"))
        return { ok: false, reason: "unavailable" };
      pending = {
        id,
        key: key?.trim() || path,
        cancel: () => service.cancelInputTest(path, key, id),
      };
      try {
        return await service.testInput(path, key, id, locale);
      } finally {
        pending = undefined;
      }
    },
    async cancelInputTest(path, key, id) {
      if (
        !disposed &&
        pending &&
        pending.id === id &&
        (key == null || typeof key === "string") &&
        pending.key === (key?.trim() || path)
      )
        await pending.cancel();
    },
  };
  overrides.set(channel, attachment);
  return () => {
    disposed = true;
    void pending?.cancel().catch(() => {});
    pending = undefined;
  };
}
