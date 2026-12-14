import type { Logger, LspLifecycleObserver } from "@lcode/contracts";
import { redactLspDiagnosticText } from "@lcode/shared";

/**
 * 根因：此前 CLI 侧未记录 LSP 进程启动/淘汰事件，且 stderr 警告被复用在 `lsp.config.invalid` 下，
 * 导致排障时无法区分配置无效、冷启动耗时、空闲回收与服务崩溃；同时 stderr 原文可能包含本机路径。
 * 修复依据：提供低基数结构化生命周期日志观察器（started/evicted 不含路径与命令，stderr 经路径/URI 脱敏并截断尾部 512 字符后仅写本地诊断日志），
 * 供本地 AppAdapters 与跨项目 ProjectNativeServer 共享。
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
    const tail = event.stderr.slice(-512).replace(/^[\uDC00-\uDFFF]/u, "");
    logger.warn?.("LSP server stderr", {
      event: "lsp.server.stderr",
      module: "adapters.lsp",
      serverId: event.serverId,
      code: event.code,
      stderr: redactLspDiagnosticText(tail).text,
    });
  };
}
