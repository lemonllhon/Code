import {
  getCurrentModelInvocationContext,
  runWithModelInvocationContext,
  type Model,
  type ModelInvocationContext,
  type ModelRequest,
  type NativeCompactionRequest,
} from "@lcode/contracts";

export function withModelInvocationContext(
  model: Model,
  createContext: (request: ModelRequest) => ModelInvocationContext,
): Model {
  const wrapped: Model = {
    get nativeCompactionCapability() {
      return model.nativeCompactionCapability;
    },
    get executionPolicy() {
      return model.executionPolicy;
    },
    get privacyScope() {
      return model.privacyScope;
    },
    ...(model.compact
      ? {
          compact: (request: NativeCompactionRequest) =>
            runWithModelInvocationContext(
              { ...getCurrentModelInvocationContext(), ...createContext(request) },
              () => model.compact!(request),
            ),
        }
      : {}),
    providerId: model.providerId,
    modelId: model.modelId,
    displayName: model.displayName,
    properties: model.properties,
    optionSpecs: model.optionSpecs,
    options: model.options,
    bind(options) {
      return withModelInvocationContext(model.bind(options), createContext);
    },
    generateText(request) {
      return runWithModelInvocationContext(
        { ...getCurrentModelInvocationContext(), ...createContext(request) },
        () => model.generateText(request),
      );
    },
    streamText(request) {
      return runWithModelInvocationContext(
        { ...getCurrentModelInvocationContext(), ...createContext(request) },
        () => model.streamText(request),
      );
    },
  };
  return Object.freeze(wrapped);
}
