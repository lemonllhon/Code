const REDACT_PATTERNS = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]"],
  [/\b(?:sk|pk|rk|ak|ghp|gho|ghu|ghs|glpat|xox[baprs])-[A-Za-z0-9._-]{8,}/gi, "[REDACTED_KEY]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}/g, "[REDACTED_JWT]"],
  [
    /\b(authorization|cookie|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret)\s*[:=]\s*([^\s,;'"`]{4,})/gi,
    "$1=[REDACTED]",
  ],
  [/[A-Za-z]:\\Users\\[^\\\s"'`<>|]+(?:\\[^\s"'`<>|]+)*/gi, "<local-path>"],
  [/\/(?:Users|home)\/[^/\s"'`<>|]+(?:\/[^\s"'`<>|]+)*/g, "<local-path>"],
];

function sanitizeWorkerReason(reason) {
  let text = "";
  try {
    if (reason instanceof Error) text = `${reason.name || "Error"}: ${reason.message || ""}`;
    else if (typeof reason === "string") text = reason;
    else text = String(reason);
  } catch {
    text = "Unserializable worker error";
  }
  text = text.replace(/\s+/g, " ").trim();
  for (const [pattern, replacement] of REDACT_PATTERNS) text = text.replace(pattern, replacement);
  return text.length > 240 ? `${text.slice(0, 237)}...` : text;
}

/**
 * 根因：插件内部未 await 的 Promise 拒绝或异步定时器异常会直接击穿整个 Worker 线程（exit 1），
 * 导致同通道其他在途请求连带中止且无脱敏诊断线索（magpie #10291）。
 * 修复依据：在 Worker 线程内注册全局隔离处理，按 AsyncLocalStorage 归属渠道与操作并脱敏写入 stderr，
 * 避免击穿在途调用，同时禁止向外泄漏凭据或宿主路径。
 */
export function installWorkerCrashIsolation({ channel, scopes, isClosed }) {
  const report = (kind, reason) => {
    if (isClosed()) return;
    const scope = scopes.getStore();
    const tag = scope?.operation ? `${channel}/${scope.operation}` : channel;
    const detail = sanitizeWorkerReason(reason);
    try {
      process.stderr.write(`[plugin-worker:${tag}] ${kind}: ${detail}\n`);
    } catch (_stderrClosed) {
      // stderr 关闭时静默忽略，防止二次异常递归。
      void _stderrClosed;
    }
  };
  process.on("unhandledRejection", (reason) => report("unhandledRejection", reason));
  process.on("uncaughtException", (error) => report("uncaughtException", error));
}
