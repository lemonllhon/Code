import type { Model } from "@lcode/contracts";
import { withModelInvocationContext } from "../methods/runtime-model.js";
import { isUnsupportedReasoningEffort } from "../methods/connectivity-reasoning.js";

export function createExtractionReviewModel(
  snapshot: Model,
  onRequest: () => void,
  onFallback: () => void,
): Model {
  // 生成与核验共享完成轮冻结的 Model。兼容决定只属于本次提取，避免影响前台和下一轮。
  const selected = snapshot.options.reasoningLevel;
  let useProviderDefault = false;
  const model = withModelInvocationContext(snapshot, () => {
    onRequest();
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
        onFallback();
        return model.generateText(effective);
      }
    },
  };
}
