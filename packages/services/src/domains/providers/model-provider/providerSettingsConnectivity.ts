import type { ModelConnectivityResult } from "@lcode/shared";
import type { ProviderSettingsView } from "@lcode/provider";
import type { ProviderSettingsConnectivityTester } from "./providerFacadeServices.js";

interface FormalModelConnectivityInput {
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
  readonly mode?: "temporary";
  readonly measureOutputTokens?: true;
  readonly signal?: AbortSignal;
  readonly selection: {
    readonly providerId: string;
    readonly modelId: string;
  };
}

type FormalModelConnectivityExecutor = (
  input: FormalModelConnectivityInput,
) => Promise<ModelConnectivityResult>;

/**
 * 设置页只传模型身份和可选临时模式，配置解析归目标 Environment 所有。
 * Provider 鉴权、headers、reasoning 映射和流消费全部由正式 Model 执行链负责。
 */
export function createProviderSettingsConnectivityTester(dependencies: {
  readonly testModelConnectivity: FormalModelConnectivityExecutor;
}): ProviderSettingsConnectivityTester {
  return async (input, signal) => {
    try {
      return await dependencies.testModelConnectivity({
        workspacePath: input.workspacePath,
        ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.outputTokens === "measure" ? { measureOutputTokens: true } : {}),
        ...(signal ? { signal } : {}),
        selection: {
          providerId: input.providerId,
          modelId: input.modelId,
        },
      });
    } catch (error) {
      return {
        success: false,
        error: { message: error instanceof Error ? error.message : String(error) },
      };
    }
  };
}

export type { ModelConnectivityResult };

export function providerConnectivityUnavailable(
  provider: ProviderSettingsView["providers"][number] | undefined,
  modelId: string,
  temporary: boolean,
): Extract<ModelConnectivityResult, { success: false }> | undefined {
  // 禁用成员仍在设置视图里。临时检测只看 Provider 配置，正式检测继续校验已发布模型。
  const model = provider?.models.find((item) => item.modelId === modelId);
  const code =
    !provider || !provider.enabled
      ? "provider-unavailable"
      : temporary
        ? provider.issues.length > 0
          ? "provider-unavailable"
          : undefined
        : !model || !model.enabled || model.issues.length > 0
          ? "model-unavailable"
          : !provider.executable
            ? "provider-unavailable"
            : !model.executable
              ? "model-unavailable"
              : undefined;
  return code
    ? {
        success: false,
        error: {
          code,
          message:
            code === "provider-unavailable"
              ? "This provider is currently unavailable for connectivity testing."
              : "This model is currently unavailable for connectivity testing.",
        },
      }
    : undefined;
}
