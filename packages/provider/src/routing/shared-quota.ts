import type {
  RoutingRequest,
  RoutingWindow,
  RoutingTokens,
  ProviderRoutingPolicy,
} from "@lcode/shared/provider-routing";
/** 私有窗口只用于核实对应资源的额度恢复。不能计入共享池或改变已记账用量。 */
interface PrivateRecoveryWindows {
  keyWindows?: readonly RoutingWindow[];
  modelWindows?: readonly RoutingWindow[];
}
/** 共享额度 owner 的窄端口；Scheduler 不依赖任何 IO 实现。 */
export interface SharedQuotaInput extends PrivateRecoveryWindows {
  /** 保留响应窗口首次读取的起点，重新准入不能把旧请求伪装成新读取。 */
  quotaReadStartedAt?: number;
  providerId: string;
  poolId: string;
  /** 池名允许用户自定义，不能依赖前缀区分显式共享池与自动生成的单 Key 池。 */
  explicitPool?: boolean;
  keyId: string;
  /** @deprecated 兼容旧调用方，不限制在途请求数。 */
  maxInFlight?: number;
  reserveRules?: ProviderRoutingPolicy["reserveRules"];
  request: Pick<RoutingRequest, "attemptId" | "scopeKey" | "modelKey" | "tokens" | "demands"> & {
    createdAt: number;
  };
  windows: readonly RoutingWindow[];
}
export interface SharedQuotaHandle {
  poolKey: string;
  leaseId: string;
  fence: string;
  sequence: number;
  expiresAt: number;
  provider?: Omit<SharedQuotaHandle, "provider">;
}
export interface RoutingQuotaDiagnostic {
  resourceId: string;
  instanceId: string;
  exploration?: "reserved" | "dispatched";
  readingRemaining?: number;
  limit?: number;
  unit?: string;
  quality: RoutingWindow["quality"];
  current?: boolean;
  coveredThroughSeq?: number;
  reserved: number;
  dispatched: number;
  endedActual: number;
  endedEstimated: number;
  folded: number;
  foldedUnknown: boolean;
  held: number;
  available?: number;
}
export interface SharedQuotaView {
  asOf: number;
  resourceCount: number;
  resourcesTruncated: boolean;
  source: "shared-owner";
  sequence: number;
  inFlight: number;
  reservations: number;
  retainedAttempts: number;
  capacity: number;
  recoveryCount?: number;
  recoveryTruncated?: boolean;
  recovery: { resource: string; revision: number; phase: string; retryAt?: number }[];
  resources: RoutingQuotaDiagnostic[];
}
export interface SharedQuotaFeedback extends PrivateRecoveryWindows {
  outcome?: "success" | "failed" | "cancelled" | "unknown";
  statusCode?: number;
  /** 原响应中的明确额度业务码，不以 HTTP 400/403 本身推断余额。 */
  quotaExhausted?: boolean;
  retryAfterMs?: number;
  /** 已归一化月度额度的绝对截止事实；缺省仍受普通限流上限约束。 */
  quotaResetAt?: number;
  rateLimitScope?: "key" | "model" | "pool" | "provider" | "request" | "shared";
}
export interface SharedQuotaCoordinator {
  reserve(input: SharedQuotaInput): Promise<SharedQuotaHandle>;
  dispatch(handle: SharedQuotaHandle): Promise<boolean>;
  cancel(handle: SharedQuotaHandle): Promise<void>;
  /** transport 确认物理结束；unknown 成功仍需归一反馈，取消不退款。 */
  finish(handle: SharedQuotaHandle, outcome?: "unknown" | "cancelled"): Promise<void>;
  rollbackDispatch(handle: SharedQuotaHandle): Promise<void>;
  usage(
    handle: SharedQuotaHandle,
    actual: Readonly<Record<string, number>>,
    tokens?: RoutingTokens,
    feedback?: SharedQuotaFeedback,
  ): Promise<void>;
  observe(
    providerId: string,
    poolId: string,
    windows: readonly RoutingWindow[],
    coversThroughSeq?: number,
    readStartedAt?: number,
  ): Promise<void>;
  observePrivateQuota?(
    providerId: string,
    poolId: string,
    keyId: string,
    windows: readonly RoutingWindow[],
  ): Promise<void>;
  inspect(providerId: string, poolId: string): Promise<SharedQuotaView>;
}
