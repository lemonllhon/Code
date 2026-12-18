/** Host-only provider authentication contract. No private grant is sent to Renderer. */
export type AuthWireProtocol =
  | "anthropic-messages"
  | "openai-chat-completions"
  | "openai-responses";
export interface AuthGrant {
  type: "oauth" | "api";
  access?: string;
  refresh?: string;
  expires?: number;
  key?: string;
  accountId?: string;
  [key: string]: unknown;
}
export interface AuthInputField {
  key: string;
  label: string;
  type: "text" | "password" | "select";
  format?: "json";
  options?: readonly { label: string; value: string; hint?: string }[];
  optional?: boolean;
  placeholder?: string;
  condition?: { key: string; value: string };
  defaultValue?: string;
}
export interface AuthMethod {
  id: string;
  label: string;
  type: "oauth" | "api";
  fields?: readonly AuthInputField[];
  kind?: "browser" | "local" | "import" | "credentials";
  description?: string;
}
export interface AuthModel {
  routingPortability?: "portable" | "account-bound" | "provider-session-bound" | "unknown";
  routingCacheTtlMs?: number;
  id: string;
  name: string;
  billing?: import("@lcode/shared").ModelBilling;
  protocol: AuthWireProtocol;
  baseURL: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  images?: boolean;
  reasoning?: boolean;
  reasoningEfforts?: readonly string[];
  serviceTiers?: readonly string[];
  maxContextWindow?: number;
  reasoningVariants?: readonly { id: string; options: Record<string, unknown> }[];
  toolCall?: boolean;
  supportsJsonSchemaOutput?: boolean;
  supportsResponsesImageGeneration?: boolean;
  inputModalities?: readonly ("text" | "image" | "video" | "audio" | "pdf")[];
}
export interface AuthDriverContext {
  /** 用户显式要求通过 Antigravity CLI 的 print 模式读取额度。 */
  readonly quotaPrintOnly?: boolean;
  /** Enhanced routing owns retries: at most one inference POST in this fetch. */
  readonly routingSingleAttempt?: true;
  readonly connectionId?: string;
  /** 当前选中账号中已发现的模型能力，手动借用端点的未知模型不继承其他模型的目录。 */
  readonly requestModel?: AuthModel;
  /** Opaque Host cache-affinity key including workspace, remote session and session facts.
   * @example { ...accountContext, requestSessionKey: JSON.stringify([workspaceKey, remoteSessionId, sessionId]) }
   */
  readonly requestSessionKey?: string;
  /** 已校验的 workspaceIdentity.trim() || workspacePath；只用于供应商项目隔离。 */
  readonly requestWorkspaceKey?: string;
  /** Host 已冻结的 turn 事实，仅用于供应商任务关联，不参与凭据身份。 */
  readonly requestTurnKey?: string;
  /** 由受信任 Runtime 在受控重建边界（压缩保留尾部、流恢复/同请求重试、新 Turn 入口、尾部含真实用户输入或跨模型交接）声明为 true；允许无活跃 CLI 租约时重建会话。 */
  readonly allowDetachedToolContinuation?: boolean;
  read(): Promise<AuthGrant | null>;
  /** Replaces the current grant; Host rejects writes after the account/attempt generation changes. */
  write(grant: AuthGrant): Promise<void>;
  /** Host-only rotation completion: caller cancellation is detached, account/owner CAS is mandatory. */
  captureRefreshCommit?(): (grant: AuthGrant) => Promise<void>;
  /** 捕获当前凭据代次；轮换的明确失效同样不能覆盖后来重新授权的账号。 */
  captureSignInReport?(): (status: "expired" | "kept" | "renewed") => Promise<void>;
  /** Retain physical rotation completion before releasing the existing account lock. */
  retainRefreshCompletion?(completion: Promise<unknown>): void;
  signal?: AbortSignal;
  reportSignIn?(status: "expired" | "kept" | "renewed"): Promise<void>;
}
export interface AuthChallenge {
  url?: string;
  instructions?: string;
  method: "auto" | "code";
  /** auto 模式下是否允许用户手动粘贴最终回调地址（或 Claude code#state）唤醒同一完成链路。 */
  canPasteCallback?: boolean;
  /** 底层 CLI 已自行打开浏览器或该方式明确为复制链接模式，前端启动时无需再次自动打开默认浏览器。 */
  suppressAutoOpen?: boolean;
  complete(code?: string): Promise<AuthGrant>;
  /** 向等待中的 auto challenge 注入手动粘贴的回调地址；输入校验失败仅抛错，不中断原回环等待。 */
  submitCallback?(value: string): Promise<void>;
  /** Batch imports use the same attempt/cancellation boundary; private grants stay in Host. */
  completeMany?(): Promise<readonly AuthImportEntry[]>;
  cancel?(): void;
}
export type AuthImportEntry =
  | { status: "ready"; grant: AuthGrant; label?: string }
  | { status: "failed" | "exists"; label?: string; error?: string };
export interface AuthDriverToolContinuationDiagnostic {
  readonly channel: string;
  readonly reason:
    | "no-epoch"
    | "lease-empty"
    | "model-mismatch"
    | "tool-id-mismatch"
    | "ambiguous-epoch";
  readonly epochCount: number;
  readonly leasedEpochCount: number;
  readonly requestedToolCount: number;
  readonly allowDetachedToolContinuation?: boolean;
  readonly hasTrailingNonToolResultBlock?: boolean;
}
export interface AuthDriver {
  /** Audited support for AuthDriverContext.routingSingleAttempt; absent means legacy only. */
  readonly routingSingleAttempt?: true;
  /**
   * 凭据刷新已由驱动内部单飞（如 NativeAccountRefresh）保护；允许同 Host 多会话推理与额度查询共享跨进程文件锁并发执行。
   */
  readonly concurrentAccountRequests?: true;
  /** Worker 是否仍持有未消费的 CLI/ACP 工具续接租约（HTTP EOF 后不可按空闲回收）。 */
  hasActiveToolContinuation?(): boolean;
  /** 所有活跃工具续接租约归零时触发，供空闲池重新排程回收。 */
  onToolContinuationIdle?(listener: () => void): () => void;
  /** 工具续接 409 拒绝时的脱敏诊断通知（仅含失配类别和计数，不含凭据或正文）。 */
  onToolContinuationDiagnostic?(
    listener: (diagnostic: AuthDriverToolContinuationDiagnostic) => void,
  ): () => void;
  checkin?(context: AuthDriverContext): Promise<import("@lcode/shared").ProviderCheckinReply>;
  methods(): Promise<readonly AuthMethod[]>;
  authorize(
    methodId: string,
    inputs: Record<string, string>,
    signal: AbortSignal,
    observe?: (diagnostic: import("@lcode/shared").ProviderAuthorizationDiagnostic) => void,
  ): Promise<AuthChallenge>;
  models(context: AuthDriverContext): Promise<readonly AuthModel[]>;
  modelCatalog?(context: AuthDriverContext): Promise<{
    models: readonly AuthModel[];
    fallback?: boolean;
  }>;
  fetch(request: Request, context: AuthDriverContext): Promise<Response>;
  quota?(context: AuthDriverContext): Promise<unknown>;
  dispose?(): void | Promise<void>;
}
export type AuthDriverFactory = (channelId: string) => Promise<AuthDriver>;
export interface AuthDriverNetworkOptions {
  resolveNetwork(): Promise<import("../provider-network.js").HostApiNetworkOptions>;
}
