import type { Logger, LspLifecycleObserver } from "@lcode/contracts";

/**
 * 根因：此前 CLI 侧未记录 LSP 进程启动/淘汰事件，且 stderr 警告被复用在 `lsp.config.invalid` 下，
 * 导致排障时无法区分配置无效、冷启动耗时、空闲回收与服务崩溃。
 * 修复依据：提供无路径、无命令正文的受控生命周期日志观察器，供本地 AppAdapters 与跨项目 ProjectNativeServer 共享。
 */
export function createLspLifecycleLogger(logger?: Logger): LspLifecycleObserver | undefined {
  if (!logger) return undefined;
  return (event) => {
    if (event.type === "started") {
      logger.info?.("LSP server started", {
        event: "lsp.server.started",
        module: "adapters.lsp",
        serverId: event.serverId,
        initDurationMs: event.initDurationMs,
        reuse: event.reuse,
      });
      return;
    }
    if (event.type === "evicted") {
      logger.info?.("LSP server evicted", {
        event: "lsp.server.evicted",
        module: "adapters.lsp",
        serverId: event.serverId,
        reason: event.reason,
      });
      return;
    }
    logger.warn?.("LSP server stderr", {
      event: "lsp.server.stderr",
      module: "adapters.lsp",
      serverId: event.serverId,
      code: event.code,
      stderr: event.stderr.slice(-512),
    });
  };
}
