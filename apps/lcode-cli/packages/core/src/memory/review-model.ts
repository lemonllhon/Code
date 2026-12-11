import type { Model } from "@lcode/contracts";
import { withModelInvocationContext } from "../model-invocation-context.js";
import { isUnsupportedReasoningEffort } from "../runtime/methods/connectivity-reasoning.js";

export function createMemoryReviewModel(
  snapshot: Model,
  onRequest?: () => void,
  onFallback?: () => void,
): Model {
  // 生成与核验继承触发轮的模型和档位；兼容重试只作用于本次整理。
  const selected = snapshot.options.reasoningLevel;
  let useProviderDefault = false;
  const model = withModelInvocationContext(snapshot, () => {
    onRequest?.();
    return useProviderDefault ? { omitReasoningOptionMap: true } : {};
  });
  return {
    ...model,
    async generateText(request) {
      const effective = selected
        ? { ...request, options: { ...request.options, reasoningLevel: selected } }
        : request;
      try {
        return await model.generateText(effective);
      } catch (error) {
        if (useProviderDefault || !isUnsupportedReasoningEffort(error)) throw error;
        request.abortSignal?.throwIfAborted();
        useProviderDefault = true;
        onFallback?.();
        return model.generateText(effective);
      }
    },
  };
}
