import type { IDisposable } from "@lcode/rpc";
import type { IFileWatcherService, ITerminalService } from "@lcode/services";

/**
 * 窗口 Host 单条 MessagePort 附件持有的终端 PTY 与文件监听作用域。
 * 原因：Window Local Host 在渲染进程 Ctrl+R 刷新、崩溃重连或远控端口断开时跨代复用，而 ITerminalService 与
 * IFileWatcherService 是窗口级单例；前端未跑卸载清理直接断连时，旧端口创建的 powershell/conhost PTY 与 fs.watch 会永久孤儿化。
 * 修复依据：按接入端口追踪其创建的 terminalId 与 watcherId，显式释放或自然退出时注销，端口关闭时幂等回收残余句柄。
 */
export function createAttachmentResourceScope(options: {
  terminalService?: ITerminalService;
  fileWatcherService?: IFileWatcherService;
}) {
  const ownedTerminals = new Map<string, IDisposable>();
  const ownedWatchers = new Set<string>();
  let disposed = false;

  function forgetTerminal(id: string): void {
    const exitSubscription = ownedTerminals.get(id);
    if (exitSubscription) {
      ownedTerminals.delete(id);
      exitSubscription.dispose();
    }
  }

  const terminalService: ITerminalService | undefined = options.terminalService
    ? {
        async create(params) {
          if (disposed) throw new Error("Service attachment is disposed");
          const created = await options.terminalService!.create(params);
          if (disposed) {
            await options.terminalService!.dispose({ id: created.id }).catch(() => undefined);
            throw new Error("Service attachment is disposed");
          }
          const exitDisposable = options.terminalService!.onDynamicExit(created.id)(() => {
            forgetTerminal(created.id);
          });
          ownedTerminals.set(created.id, exitDisposable);
          return created;
        },
        write: (params) => options.terminalService!.write(params),
        resize: (params) => options.terminalService!.resize(params),
        async dispose(params) {
          forgetTerminal(params.id);
          await options.terminalService!.dispose(params);
        },
        onDynamicData: (id) => options.terminalService!.onDynamicData(id),
        onDynamicExit: (id) => options.terminalService!.onDynamicExit(id),
        ...(options.terminalService.onDynamicOutput
          ? { onDynamicOutput: (id: string) => options.terminalService!.onDynamicOutput!(id) }
          : {}),
        ...(options.terminalService.beginOutputFlowControl
          ? {
              beginOutputFlowControl: (params: { id: string }) =>
                options.terminalService!.beginOutputFlowControl!(params),
            }
          : {}),
        ...(options.terminalService.acknowledgeOutput
          ? {
              acknowledgeOutput: (params: { id: string; leaseId: string; offset: number }) =>
                options.terminalService!.acknowledgeOutput!(params),
            }
          : {}),
      }
    : undefined;

  const fileWatcherService: IFileWatcherService | undefined = options.fileWatcherService
    ? {
        async watch(params) {
          if (disposed) throw new Error("Service attachment is disposed");
          const created = await options.fileWatcherService!.watch(params);
          if (disposed) {
            await options.fileWatcherService!.unwatch({ id: created.id }).catch(() => undefined);
            throw new Error("Service attachment is disposed");
          }
          ownedWatchers.add(created.id);
          return created;
        },
        async unwatch(params) {
          ownedWatchers.delete(params.id);
          await options.fileWatcherService!.unwatch(params);
        },
        disposeAll() {
          const ids = [...ownedWatchers];
          ownedWatchers.clear();
          for (const id of ids) {
            void options.fileWatcherService!.unwatch({ id }).catch(() => undefined);
          }
        },
        onDynamicChange: (id) => options.fileWatcherService!.onDynamicChange(id),
      }
    : undefined;

  return {
    terminalService,
    fileWatcherService,
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      const terminalIds = [...ownedTerminals.keys()];
      for (const id of terminalIds) forgetTerminal(id);
      const watcherIds = [...ownedWatchers];
      ownedWatchers.clear();
      await Promise.allSettled([
        ...terminalIds.map((id) => options.terminalService!.dispose({ id })),
        ...watcherIds.map((id) => options.fileWatcherService!.unwatch({ id })),
      ]);
    },
  };
}
