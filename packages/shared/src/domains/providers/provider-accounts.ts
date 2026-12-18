import { z } from "zod";
import { modelBillingSchema } from "./model-catalog.js";
import type { ProviderAccountCheckinState } from "./provider-account-checkin.js";

const modelOptionName = z.string().min(1).max(80);
export const providerAccountReasoningOptionsSchema = z.object({
  reasoningEffort: modelOptionName.optional(),
  effort: modelOptionName.optional(),
  thinking: z
    .object({
      type: modelOptionName.optional(),
      budgetTokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
  thinkingConfig: z
    .object({
      includeThoughts: z.boolean().optional(),
      thinkingLevel: modelOptionName.optional(),
      thinkingBudget: z.number().int().min(-1).optional(),
    })
    .optional(),
});

export const providerAccountModelSchema = z
  .object({
    routingPortability: z
      .enum(["portable", "account-bound", "provider-session-bound", "unknown"])
      .optional(),
    routingCacheTtlMs: z.number().int().positive().max(604800000).optional(),
    id: z.string().min(1),
    name: z.string(),
    billing: modelBillingSchema.optional(),
    protocol: z.enum(["anthropic-messages", "openai-chat-completions", "openai-responses"]),
    contextWindow: z.number().positive().optional(),
    maxOutputTokens: z.number().positive().optional(),
    images: z.boolean().optional(),
    reasoning: z.boolean().optional(),
    reasoningEfforts: z.array(modelOptionName).max(32).optional(),
    serviceTiers: z.array(modelOptionName).max(16).optional(),
    maxContextWindow: z.number().positive().optional(),
    reasoningVariants: z
      .array(
        z.object({ id: modelOptionName, options: providerAccountReasoningOptionsSchema }).strict(),
      )
      .max(32)
      .optional(),
    toolCall: z.boolean().optional(),
    supportsJsonSchemaOutput: z.boolean().optional(),
    supportsResponsesImageGeneration: z.boolean().optional(),
    inputModalities: z
      .array(z.enum(["text", "image", "video", "audio", "pdf"]))
      .max(5)
      .optional(),
  })
  .strict();
export interface ProviderAccountField {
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
export interface ProviderAccountMethod {
  id: string;
  label: string;
  type: "oauth" | "api";
  fields?: readonly ProviderAccountField[];
  kind?: "browser" | "local" | "import" | "credentials";
  description?: string;
}
export interface ProviderAccountChannel {
  pluginVersion?: string;
  checkinSupported?: boolean;
  /** 第三方 OAuth 插件主动声明的封禁/风控警示；插件只能追加风险标记，不能取消内置警示。 */
  risk?: boolean;
  /** 已经过单行化、Bidi/控制字符过滤及 300 码点上限校验的纯文本风险说明。 */
  riskNote?: string;
  id: string;
  name: string;
  methods: readonly ProviderAccountMethod[];
  error?: string;
}
export type ProviderAccountModel = z.infer<typeof providerAccountModelSchema>;
export interface ProviderAccount {
  checkin?: ProviderAccountCheckinState & { running?: boolean };
  connectionId: string;
  channelId: string;
  displayName: string;
  enabled: boolean;
  status: "ready" | "loading" | "error";
  models: readonly ProviderAccountModel[];
  error?: string;
  authorizationStatus?: "expired" | "kept" | "renewed";
  /** Claude 30 天登录态在 7 天预警窗口内或已到期时的 ISO 截止时间；仅在 Host 投影期计算，不落盘缓存。 */
  signInExpiresAt?: string;
}
export interface ProviderAccountView {
  canManageOAuthPlugins?: boolean;
  revision: number;
  channels: readonly ProviderAccountChannel[];
  accounts: readonly ProviderAccount[];
}
export const providerAuthorizationDiagnosticSchema = z.strictObject({
  phase: z.enum([
    "preparing",
    "waiting",
    "exchange",
    "identity",
    "persisting",
    "post-login",
    "completed",
  ]),
  code: z
    .enum(["timeout", "network", "rejected", "cancelled", "dependency", "storage", "unknown"])
    .optional(),
  status: z.number().int().min(400).max(599).optional(),
  retryable: z.boolean().optional(),
  credentialsSaved: z.boolean(),
  followupPending: z.boolean().optional(),
});
export type ProviderAuthorizationDiagnostic = z.infer<typeof providerAuthorizationDiagnosticSchema>;
export interface ProviderAuthorization {
  diagnostic?: ProviderAuthorizationDiagnostic;
  attemptId: string;
  channelId: string;
  methodId: string;
  status: "pending" | "completed" | "cancelled" | "failed";
  url?: string;
  instructions?: string;
  method: "auto" | "code";
  /** 当前等待中的 auto 授权是否支持手动粘贴最终回调地址（或 Claude code#state）完成授权。 */
  canPasteCallback?: boolean;
  /** 底层 CLI 已自行打开浏览器或该方式明确为复制链接模式，前端启动时不再自动拉起系统默认浏览器。 */
  suppressAutoOpen?: boolean;
  error?: string;
  connectionId?: string;
  results?: readonly ProviderAccountImportResult[];
}
export interface ProviderAccountImportResult {
  index: number;
  label?: string;
  status: "added" | "updated" | "exists" | "failed";
  connectionId?: string;
  error?: "invalid_credentials" | "authorization_failed";
}
export const startProviderAuthorizationSchema = z
  .object({
    channelId: z.string().min(1),
    methodId: z.string().min(1),
    inputs: z.record(z.string(), z.string()).optional(),
  })
  .strict();
export type StartProviderAuthorization = z.infer<typeof startProviderAuthorizationSchema>;
