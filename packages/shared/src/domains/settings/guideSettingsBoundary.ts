import { z } from "zod";
import type { AppSettings } from "../../protocol/ipc/protocol.js";

/**
 * `/guide` 配置自检允许直接写入的非敏感偏好白名单。
 * 严禁包含代理、端点、数据目录、远端设备、供应商密钥、WebSearch API Key 或隐私词表/规则。
 */
export const GUIDE_WRITABLE_SETTINGS_KEYS = [
  "localePreference",
  "memoryEnabled",
  "sessionRecallEnabled",
  "nativeSearchEnhancementsEnabled",
  "messageStreamShowReasoning",
  "messageStreamShowTodos",
  "toolGroupingExploreEnabled",
  "toolGroupingTerminalEnabled",
  "toolGroupingChangesEnabled",
  "askUserQuestionAutoResolutionEnabled",
  "taskAutoArchiveEnabled",
  "keepAwakeWhileRunning",
  "autoGenerateGitCommitMessage",
  "autoOpenGitCommitReview",
  "composerPredictionsEnabled",
  "proactiveSuggestionsEnabled",
] as const;

export type GuideWritableSettingKey = (typeof GUIDE_WRITABLE_SETTINGS_KEYS)[number];

const GUIDE_WRITABLE_KEY_SET = new Set<string>(GUIDE_WRITABLE_SETTINGS_KEYS);

const guideSettingsPatchSchema = z
  .object({
    localePreference: z.enum(["system", "zh-CN", "en-US"]).optional(),
    memoryEnabled: z.boolean().optional(),
    sessionRecallEnabled: z.boolean().optional(),
    nativeSearchEnhancementsEnabled: z.boolean().optional(),
    messageStreamShowReasoning: z.boolean().optional(),
    messageStreamShowTodos: z.boolean().optional(),
    toolGroupingExploreEnabled: z.boolean().optional(),
    toolGroupingTerminalEnabled: z.boolean().optional(),
    toolGroupingChangesEnabled: z.boolean().optional(),
    askUserQuestionAutoResolutionEnabled: z.boolean().optional(),
    taskAutoArchiveEnabled: z.boolean().optional(),
    keepAwakeWhileRunning: z.boolean().optional(),
    autoGenerateGitCommitMessage: z.boolean().optional(),
    autoOpenGitCommitReview: z.boolean().optional(),
    composerPredictionsEnabled: z.boolean().optional(),
    proactiveSuggestionsEnabled: z.boolean().optional(),
  })
  .strict();

export interface GuideSanitizedSettingsSnapshot {
  preferences: {
    locale: AppSettings["locale"];
    localePreference: AppSettings["localePreference"];
    memoryEnabled: boolean;
    sessionRecallEnabled: boolean;
    nativeSearchEnhancementsEnabled: boolean;
    messageStreamShowReasoning: boolean;
    messageStreamShowTodos: boolean;
    toolGroupingExploreEnabled: boolean;
    toolGroupingTerminalEnabled: boolean;
    toolGroupingChangesEnabled: boolean;
    askUserQuestionAutoResolutionEnabled: boolean;
    taskAutoArchiveEnabled: boolean;
    keepAwakeWhileRunning: boolean;
    autoGenerateGitCommitMessage: boolean;
    autoOpenGitCommitReview: boolean;
    composerPredictionsEnabled: boolean;
    proactiveSuggestionsEnabled: boolean | undefined;
    receivePreviewUpdates: boolean;
    autoDownloadAndInstallUpdates: boolean;
    defaultSessionExecutionMode: AppSettings["defaultSessionExecutionMode"];
  };
  networkSummary: {
    httpProxyConfigured: boolean;
    noProxyConfigured: boolean;
    customCaConfigured: boolean;
    webSearchFallbackMode: string;
    webSearchFallbackHasApiKey: boolean;
  };
  privacySummary: {
    enabled: boolean;
    secrets: boolean;
    emails: boolean;
    phones: boolean;
    cnPii: boolean;
    mediaMode: string;
    ocrEngine: string;
    wordCount: number;
    allowCount: number;
    ruleCount: number;
    providerOverrideCount: number;
  };
  writableKeys: readonly GuideWritableSettingKey[];
}

export type GuideSettingsPatchValidationResult =
  | {
      ok: true;
      patch: Partial<Pick<AppSettings, GuideWritableSettingKey>>;
      keys: GuideWritableSettingKey[];
    }
  | { ok: false; rejectedKeys: string[]; error: string };

/**
 * 为 `/guide` 生成受限脱敏设置快照：仅返回非敏感偏好与状态/计数摘要，
 * 绝不暴露代理地址、API Key、隐私词表、放行词、正则原文、路径或远端凭据引用。
 */
export function sanitizeAppSettingsForGuide(settings: AppSettings): GuideSanitizedSettingsSnapshot {
  const privacy = settings.providerExecutionPolicy?.privacy;
  const fallback = settings.webSearchFallback;
  const providerOverrides = settings.providerExecutionPolicy?.providers;
  return {
    preferences: {
      locale: settings.locale,
      localePreference: settings.localePreference,
      memoryEnabled: Boolean(settings.memoryEnabled),
      sessionRecallEnabled: Boolean(settings.sessionRecallEnabled),
      nativeSearchEnhancementsEnabled: settings.nativeSearchEnhancementsEnabled ?? true,
      messageStreamShowReasoning: settings.messageStreamShowReasoning ?? true,
      messageStreamShowTodos: Boolean(settings.messageStreamShowTodos),
      toolGroupingExploreEnabled: settings.toolGroupingExploreEnabled ?? true,
      toolGroupingTerminalEnabled: settings.toolGroupingTerminalEnabled ?? true,
      toolGroupingChangesEnabled: Boolean(settings.toolGroupingChangesEnabled),
      askUserQuestionAutoResolutionEnabled: settings.askUserQuestionAutoResolutionEnabled ?? true,
      taskAutoArchiveEnabled: Boolean(settings.taskAutoArchiveEnabled),
      keepAwakeWhileRunning: Boolean(settings.keepAwakeWhileRunning),
      autoGenerateGitCommitMessage: Boolean(settings.autoGenerateGitCommitMessage),
      autoOpenGitCommitReview: settings.autoOpenGitCommitReview ?? true,
      composerPredictionsEnabled: Boolean(settings.composerPredictionsEnabled),
      proactiveSuggestionsEnabled: settings.proactiveSuggestionsEnabled,
      receivePreviewUpdates: Boolean(settings.receivePreviewUpdates),
      autoDownloadAndInstallUpdates: Boolean(settings.autoDownloadAndInstallUpdates),
      defaultSessionExecutionMode: settings.defaultSessionExecutionMode,
    },
    networkSummary: {
      httpProxyConfigured: Boolean(settings.httpProxy?.trim()),
      noProxyConfigured: Boolean(settings.httpProxyNoProxy?.trim()),
      customCaConfigured: Boolean(settings.httpProxyCaCertPath?.trim()),
      webSearchFallbackMode: fallback?.provider ?? "off",
      webSearchFallbackHasApiKey: Boolean(fallback?.apiKey?.trim()),
    },
    privacySummary: {
      enabled: settings.privacyProtectionEnabled ?? false,
      secrets: privacy?.secrets ?? true,
      emails: privacy?.emails ?? false,
      phones: privacy?.phones ?? false,
      cnPii: privacy?.cnPii ?? false,
      mediaMode: privacy?.media ?? "allow",
      ocrEngine: privacy?.ocrEngine ?? "auto",
      wordCount: privacy?.words?.length ?? 0,
      allowCount: privacy?.allow?.length ?? 0,
      ruleCount: privacy?.rules?.length ?? 0,
      providerOverrideCount: providerOverrides ? Object.keys(providerOverrides).length : 0,
    },
    writableKeys: GUIDE_WRITABLE_SETTINGS_KEYS,
  };
}

/**
 * 严格校验 `/guide` 提交的设置修改：fail-closed 拒绝白名单之外的任何键，
 * 并校验每个白名单键的值域合法性。
 */
export function validateGuideSettingsPatch(
  rawPatch: Record<string, unknown>,
): GuideSettingsPatchValidationResult {
  const entries = Object.entries(rawPatch);
  if (entries.length === 0) {
    return {
      ok: false,
      rejectedKeys: [],
      error: "Settings patch must contain at least one allowed key",
    };
  }
  const rejectedKeys = entries
    .map(([key]) => key)
    .filter((key) => !GUIDE_WRITABLE_KEY_SET.has(key));
  if (rejectedKeys.length > 0) {
    return {
      ok: false,
      rejectedKeys,
      error: `Disallowed settings key(s) for /guide self-check: ${rejectedKeys.join(", ")}`,
    };
  }
  const parsed = guideSettingsPatchSchema.safeParse(rawPatch);
  if (!parsed.success) {
    return {
      ok: false,
      rejectedKeys: [],
      error: parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; "),
    };
  }
  const keys = Object.keys(rawPatch) as GuideWritableSettingKey[];
  const patch: Partial<Pick<AppSettings, GuideWritableSettingKey>> = {};
  for (const key of keys) {
    (patch as Record<string, unknown>)[key] = (parsed.data as Record<string, unknown>)[key];
  }
  return { ok: true, patch, keys };
}
