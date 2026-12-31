export interface ComputerUseRuntimeContext {
  sessionId: string;
  runtimeScope: "main" | "subagent";
  /** Never activate or refocus a window when verifying actual native input. */
  requireForeground?: boolean;
  workspaceKey: string;
  workspacePath?: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  turnId?: string;
  clientMode?: "web-remote-replayable" | "desktop-continuous";
  deliveryKind?: "web-remote-replayable" | "desktop-continuous";
  trace?: Record<string, unknown>;
}

export interface ComputerUseRuntimeExecuteInput {
  toolName: string;
  arguments?: unknown;
  context: ComputerUseRuntimeContext;
  signal?: AbortSignal;
}

export interface ComputerUseRuntime {
  execute(input: ComputerUseRuntimeExecuteInput): Promise<unknown>;
  closeSession(context: ComputerUseRuntimeContext): Promise<void>;
  dispose(): Promise<void>;
}

/**
 * 低频异常路径的可选日志注入点（结构兼容 @lcode/contracts 的 Logger）。
 * 缺省零日志；runtime 只落 warn（门拒绝、驱动动作异常、dispose 失败），禁 console。
 */
export interface ComputerUseRuntimeLogger {
  debug?(message: string, meta?: Record<string, unknown>): void;
  info?(message: string, meta?: Record<string, unknown>): void;
  warn?(message: string, meta?: Record<string, unknown>): void;
  error?(message: string, error?: unknown, meta?: Record<string, unknown>): void;
}

export interface ComputerUseRuntimeOptions {
  brokerSocketPath?: string;
  /** Helper broker 的进程级 capability；必须与 socket 同批下发。 */
  brokerCapability?: string;
  /** transport credential generation。缺省为兼容代次 0。 */
  brokerGeneration?: number;
  refreshMarkerPath?: string;
  /** V2 阶段 2 点击穿透屏幕视觉层本地管道路径（仅本地桌面态定向注入）。 */
  overlaySocketPath?: string;
  /** V2 阶段 2 视觉层本地管道会话鉴权令牌。 */
  overlayToken?: string;
  /** V2 阶段 4 原生 Rust 执行底座（lcode-cua-native）可执行文件路径。 */
  nativeHelperV2BinaryPath?: string;
  env?: Record<string, string | undefined>;
  logger?: ComputerUseRuntimeLogger;
  onVisualAction?: (event: {
    toolName: string;
    arguments: Record<string, unknown>;
    context: ComputerUseRuntimeContext;
  }) => void;
}

export declare function createComputerUseRuntime(
  options?: ComputerUseRuntimeOptions,
): ComputerUseRuntime;

export {
  executeActionBatch,
  type ActionBatchResult,
  type ActionBatchStep,
} from "./src/broker/action-batch.js";
export {
  computeZoomCropRegion,
  mapCropCoordToScreen,
  type ZoomCropRegion,
} from "./src/broker/crop-zoom.js";
export {
  createNativeCuaHelperV2Client,
  probeNativeCuaHelperV2,
  type NativeCuaHelperV2Client,
  type NativeCuaHelperV2ProbeResult,
  type NativePointerLeaseBeginResult,
  type NativePointerLeaseEndResult,
} from "./src/broker/native-helper-v2.js";
