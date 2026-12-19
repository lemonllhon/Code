import {
  DEFAULT_LCODE_MODEL_CONTEXT_BUDGET_STRATEGY,
  type AppSettings,
  type LCodeSessionRuntimePreferencesResult,
  type LCodeSessionRuntimePreferencesScope,
} from "@lcode/shared";

/** 原 Host 偏好通道；未配置的新可选字段不改变默认报文形状。 */
export function buildLocalSessionRuntimePreferences(
  settings: Partial<AppSettings>,
  _scope: LCodeSessionRuntimePreferencesScope,
): LCodeSessionRuntimePreferencesResult {
  return {
    ...(settings.providerExecutionPolicy
      ? { providerExecutionPolicy: settings.providerExecutionPolicy }
      : {}),
    ...(settings.privacyProtectionEnabled !== undefined
      ? { privacyProtectionEnabled: settings.privacyProtectionEnabled }
      : {}),
    askUserQuestionAutoResolutionEnabled: settings.askUserQuestionAutoResolutionEnabled !== false,
    nativeSearchEnhancementsEnabled: settings.nativeSearchEnhancementsEnabled !== false,
    ...(settings.webSearchFallback?.enabled === true
      ? { webSearchFallback: settings.webSearchFallback }
      : {}),
    memoryEnabled: settings.memoryEnabled === true,
    // 召回观测默认开启；不扩展默认报文以兼容旧 strict Agent，仅显式关闭时下发 false。
    ...(settings.memoryObservationEnabled === false ? { memoryObservationEnabled: false } : {}),
    sessionRecallEnabled: settings.sessionRecallEnabled === true,
    // 旧 Agent 对偏好结果做 strict 校验，profile 缺省时不能新增字段导致兼容报文被拒绝。
    ...(settings.memoryStorageLocation === "workspace"
      ? { memoryStorageLocation: "workspace" as const }
      : {}),
    // 回切 profile 也必须冻结较新版本；否则延迟启动的旧 Runtime 可以回退已准备的位置标记。
    ...((settings.memoryStorageRevision ?? 0) > 0
      ? { memoryStorageRevision: settings.memoryStorageRevision }
      : {}),
    modelContextBudgetStrategy: DEFAULT_LCODE_MODEL_CONTEXT_BUDGET_STRATEGY,
    // 内置终端 Shell 仅作用于用户交互 PTY（terminalService），不再下发给 Agent Runtime，
    // 避免用户选择高启动延迟的 PowerShell 7 等终端时旁路 lcode-execd 极速引擎与 POSIX 只读免审批。
  };
}
