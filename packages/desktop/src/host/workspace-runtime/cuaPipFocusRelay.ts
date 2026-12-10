import { ICuaPipSessionService, type ServiceCollection } from "@lcode/services";

type CuaPipFocusEvent = Parameters<
  NonNullable<ReturnType<ServiceCollection["getOptional"]>> extends never
    ? never
    : import("@lcode/services").CuaPipSessionService["publishFocus"]
>[0];

/**
 * 协调启动期早于 `localServices` 就绪到达的窗口焦点变更事件。
 * 修复原因：主进程窗口初始焦点通知常在 Host `initializing local services` 完成前到达；
 * 暂存最新一条并在服务装配完成后补发，消除启动期误告警且不丢失真实初始焦点。
 */
export function createCuaPipFocusRelay(onMissingService: () => void) {
  let pendingFocusEvent: CuaPipFocusEvent | null = null;
  return {
    handleFocusChanged(
      event: CuaPipFocusEvent,
      activeServices: ServiceCollection | null,
      isHostDisposed: boolean,
    ): void {
      if (!activeServices) {
        if (!isHostDisposed) {
          pendingFocusEvent = event;
        }
        return;
      }
      const service = activeServices.getOptional(ICuaPipSessionService);
      if (service) {
        void service.publishFocus(event);
      } else {
        onMissingService();
      }
    },
    flushReadyServices(services: ServiceCollection): void {
      if (!pendingFocusEvent) return;
      const buffered = pendingFocusEvent;
      pendingFocusEvent = null;
      void services.getOptional(ICuaPipSessionService)?.publishFocus(buffered);
    },
    clear(): void {
      pendingFocusEvent = null;
    },
  };
}
