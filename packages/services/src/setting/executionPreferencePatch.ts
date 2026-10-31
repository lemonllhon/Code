import type { AppSettings } from "@lcode/shared";
type ExecutionPreferenceFields = Pick<
  AppSettings,
  "providerExecutionPolicy" | "projectExecutionPreferences"
>;

/**
 * 供应商覆盖按 providerId 整组替换：UI 每次提交该供应商的完整覆盖。
 * 空覆盖表示恢复继承，直接删除，避免在设置里留下无效分支。
 */
function mergeProviderPolicyOverrides(
  current: ExecutionPreferenceFields["providerExecutionPolicy"],
  patch: NonNullable<ExecutionPreferenceFields["providerExecutionPolicy"]>["providers"],
): NonNullable<ExecutionPreferenceFields["providerExecutionPolicy"]>["providers"] {
  if (!patch) return current?.providers;
  const providers = { ...current?.providers };
  for (const [providerId, override] of Object.entries(patch)) {
    if (!override.context && !override.privacy) delete providers[providerId];
    else providers[providerId] = override;
  }
  return Object.keys(providers).length ? providers : undefined;
}

/** 原设置队列内合并分组补丁；此处不持有另一份设置状态。 */
export function mergeExecutionPreferencePatch(
  current: ExecutionPreferenceFields,
  patch: Partial<ExecutionPreferenceFields>,
): ExecutionPreferenceFields {
  const providers = mergeProviderPolicyOverrides(
    current.providerExecutionPolicy,
    patch.providerExecutionPolicy?.providers,
  );
  return {
    providerExecutionPolicy: patch.providerExecutionPolicy
      ? {
          context: {
            ...current.providerExecutionPolicy?.context,
            ...patch.providerExecutionPolicy.context,
          },
          privacy: {
            ...current.providerExecutionPolicy?.privacy,
            ...patch.providerExecutionPolicy.privacy,
          },
          ...(providers ? { providers } : {}),
        }
      : current.providerExecutionPolicy,
    projectExecutionPreferences: patch.projectExecutionPreferences
      ? Object.fromEntries(
          Object.entries({
            ...current.projectExecutionPreferences,
            ...patch.projectExecutionPreferences,
          }).map(([scope, preference]) => [
            scope,
            { ...current.projectExecutionPreferences?.[scope], ...preference },
          ]),
        )
      : current.projectExecutionPreferences,
  };
}
