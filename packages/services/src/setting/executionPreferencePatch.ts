import type { AppSettings } from "@lcode/shared";
type ExecutionPreferenceFields = Pick<
  AppSettings,
  "providerExecutionPolicy" | "projectExecutionPreferences"
>;

/** 原设置队列内合并分组补丁；此处不持有另一份设置状态。 */
export function mergeExecutionPreferencePatch(
  current: ExecutionPreferenceFields,
  patch: Partial<ExecutionPreferenceFields>,
): ExecutionPreferenceFields {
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
