import * as nodeModule from "node:module";

interface NodeModuleWithCompileCache {
  flushCompileCache?: () => void;
}

const DEFAULT_FLUSH_DELAY_MS = 500;

/**
 * 协议常驻进程就绪后延迟触发一次 V8 `module.flushCompileCache()`。
 *
 * 根因：Node.js 默认只在进程正常退出时将 `NODE_COMPILE_CACHE` 写盘；
 * Desktop 下的 `app-server` 属于长驻守护进程（且关闭时可能被 taskkill / SIGKILL 终止），
 * 若不主动 flush，跨工作区冷启无法命中首次编译缓存。
 * 策略：延后到首轮 `hello` / `session.subscribe` 关键路径之后执行，并 `.unref()` 避免阻塞进程退出。
 */
export function scheduleProtocolCompileCacheFlush(delayMs = DEFAULT_FLUSH_DELAY_MS): () => void {
  const flush = (nodeModule as NodeModuleWithCompileCache).flushCompileCache;
  if (typeof flush !== "function") {
    return () => {};
  }
  const timer = setTimeout(() => {
    try {
      flush();
    } catch {
      // Compile cache 持久化属于纯性能优化，失败静默忽略，不影响协议服务运行。
    }
  }, delayMs);
  timer.unref?.();
  return () => {
    clearTimeout(timer);
  };
}
