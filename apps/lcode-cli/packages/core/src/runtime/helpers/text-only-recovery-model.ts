import type { Model, ModelRequest } from "@lcode/contracts";
import { projectMessagesForInputFormat } from "./media-capability.js";

/** 用户明确同意后的本轮投影；不改共享 Model、文件或 canonical history。 */
export function createTextOnlyRecoveryModel(model: Model): Model {
  const properties = {
    ...model.properties,
    inputFormat: {
      ...model.properties.inputFormat,
      supportsImage: false,
      supportsAudio: false,
      supportsPdf: false,
      supportsVideo: false,
    },
  };
  const project = (request: ModelRequest): ModelRequest => ({
    ...request,
    // 原生窗口不透明，可能仍引用被拒绝的图片；文字恢复不能复用该窗口。
    nativeContext: undefined,
    messages: projectMessagesForInputFormat(request.messages, properties.inputFormat).messages,
  });
  return {
    executionPolicy: model.executionPolicy,
    privacyScope: model.privacyScope,
    providerId: model.providerId,
    modelId: model.modelId,
    displayName: model.displayName,
    properties,
    optionSpecs: model.optionSpecs,
    options: model.options,
    bind: (options) => createTextOnlyRecoveryModel(model.bind(options)),
    generateText: (request) => model.generateText(project(request)),
    streamText: (request) => model.streamText(project(request)),
  };
}
