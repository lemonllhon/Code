import {
  DEFAULT_LCODE_MODEL_CONTEXT_BUDGET_STRATEGY,
  type AppSettings,
  type LCodeSessionRuntimePreferencesResult,
  type LCodeSessionRuntimePreferencesScope,
} from "@lcode/shared";

/** 原 Host 偏好通道；未配置的新可选字段不改变默认报文形状。 */
export function buildLocalSessionRuntimePreferences(
  settings: Partial<AppSettings>,
  scope: LCodeSessionRuntimePreferencesScope,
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
    memoryEnabled: settings.memoryEnabled === true,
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
    // Shell 仅在 user-execution 更新；全局执行策略由两个安全边界读取。
    ...(scope === "user-execution" && settings.integratedTerminalShell
      ? { integratedTerminalShell: settings.integratedTerminalShell }
      : {}),
  };
}
