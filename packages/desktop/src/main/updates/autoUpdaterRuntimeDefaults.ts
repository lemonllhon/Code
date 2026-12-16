import type { Logger } from "electron-updater";

/** 与 electron-updater ElectronHttpExecutor 的 NET_SESSION_NAME 严格对齐。 */
export const ELECTRON_UPDATER_PARTITION = "electron-updater";

export function resolveUpdaterNetworkFetch(
  electronModule: {
    session?: {
      fromPartition?: (
        partition: string,
        options: { cache: boolean },
      ) => { fetch?: (input: string, init?: RequestInit) => Promise<Response> };
    };
  },
  fallbackFetch: (url: string, init: RequestInit) => Promise<Response>,
): (url: string, init: RequestInit) => Promise<Response> {
  const partitionSession =
    typeof electronModule.session?.fromPartition === "function"
      ? electronModule.session.fromPartition(ELECTRON_UPDATER_PARTITION, { cache: false })
      : undefined;
  return typeof partitionSession?.fetch === "function"
    ? (url, init) => partitionSession.fetch!(url, init)
    : fallbackFetch;
}

export function redactUpdateFeedUrlForLog(value: string): string {
  try {
    const url = new URL(value);
    url.username = "";
    url.password = "";
    if (url.search) {
      url.search = "?<redacted>";
    }
    url.hash = "";
    return url.toString();
  } catch {
    return "<invalid-url>";
  }
}

export function readSwitchValue(argv: readonly string[], switchName: string): string | undefined {
  const equalsPrefix = `${switchName}=`;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg) continue;
    if (arg.startsWith(equalsPrefix)) {
      return arg.slice(equalsPrefix.length).trim() || undefined;
    }
    if (arg === switchName) {
      const next = argv[index + 1];
      return next && !next.startsWith("--") ? next.trim() || undefined : undefined;
    }
  }
  return undefined;
}

interface AutoUpdaterLoggerSink {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  debug: (...args: unknown[]) => void;
}

interface AutoUpdaterConfigurable {
  autoDownload: boolean;
  disableDifferentialDownload: boolean;
  disableWebInstaller?: boolean;
  autoInstallOnAppQuit: boolean;
  logger: Logger | null;
}

const TRANSIENT_AUTO_UPDATE_NETWORK_PATTERN =
  /net::ERR_(?:NETWORK_CHANGED|INTERNET_DISCONNECTED|CONNECTION_(?:CLOSED|RESET|ABORTED|REFUSED|TIMED_OUT)|TIMED_OUT|NAME_NOT_RESOLVED|ADDRESS_UNREACHABLE|QUIC_PROTOCOL_ERROR|HTTP2_PROTOCOL_ERROR)|(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR_SOCKET)\b/i;

export function isTransientAutoUpdateNetworkError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? "");
  return TRANSIENT_AUTO_UPDATE_NETWORK_PATTERN.test(text);
}

/**
 * 根因：单次后台轮询断网时，electron-updater 内部 logger.error、on("error") 与 checkForUpdates().catch 会连打 3 条 [error]。
 * 修复依据：按 checkId 去重事件与 Promise 拒绝，并在无手动检查/无活跃下载的后台轮询中将瞬态网络抖动降级为单条 warn。
 */
export function createAutoUpdateCheckDiagnosticTracker() {
  let currentCheckId: number | null = null;
  let currentReason = "";
  let currentFailureReported = false;
  return {
    begin(checkId: number, reason: string) {
      currentCheckId = checkId;
      currentReason = reason;
      currentFailureReported = false;
    },
    claimFailure(checkId: number | null): boolean {
      if (checkId !== null && checkId === currentCheckId) {
        if (currentFailureReported) return false;
        currentFailureReported = true;
      }
      return true;
    },
    isBackgroundCheck(checkId: number | null): boolean {
      return (
        checkId !== null &&
        checkId === currentCheckId &&
        (currentReason === "poll" || currentReason === "startup")
      );
    },
    logFailure(
      sink: Pick<AutoUpdaterLoggerSink, "warn" | "error">,
      source: string,
      error: unknown,
      options: { checkId: number | null; isInteractiveOrDownloading: boolean },
    ): void {
      if (
        !options.isInteractiveOrDownloading &&
        this.isBackgroundCheck(options.checkId) &&
        isTransientAutoUpdateNetworkError(error)
      ) {
        sink.warn(`[auto-update] ${source}:`, error);
        return;
      }
      sink.error(`[auto-update] ${source}:`, error);
    },
  };
}

/**
 * 统一配置 electron-updater 运行期开关与日志门禁：
 * 1. Windows 安装包为完整 NSIS 安装器，显式 `disableWebInstaller = true` 消除启动更新告警；
 * 2. 默认屏蔽 electron-updater debug 级近千行 blockmap JSON 与 Range 日志，仅在 `LCODE_AUTO_UPDATE_DEBUG=1` 时透传；
 * 3. electron-updater 内部 error 在随后仍会 emit("error")，瞬态网络异常在内部桥接层降为 debug，交由主状态机单点记录。
 */
export function configureAutoUpdaterRuntimeDefaults(
  updater: AutoUpdaterConfigurable,
  sink: AutoUpdaterLoggerSink,
  platform: NodeJS.Platform = process.platform,
): void {
  updater.autoDownload = false;
  updater.disableDifferentialDownload = true;
  updater.disableWebInstaller = true;
  updater.autoInstallOnAppQuit = platform === "linux";
  updater.logger = {
    info: (message: unknown) => sink.info(message),
    warn: (message: unknown) => sink.warn(message),
    error: (message: unknown) => {
      if (isTransientAutoUpdateNetworkError(message)) {
        if (process.env.LCODE_AUTO_UPDATE_DEBUG === "1") sink.debug(message);
        return;
      }
      sink.error(message);
    },
    debug: (message: string) => {
      if (process.env.LCODE_AUTO_UPDATE_DEBUG === "1") {
        sink.debug(message);
      }
    },
  };
}
