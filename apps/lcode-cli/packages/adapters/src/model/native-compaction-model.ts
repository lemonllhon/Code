import type { Model, ModelRequest, NativeCompactionCapability } from "@lcode/contracts";
import {
  runNativeWire,
  streamNativeWire,
  type NativeWireOperation,
} from "./native-compaction-wire.js";

/** Public Model decorator keeps binding, original Runner, cancellation and accounting intact. */
export function withNativeCompaction(model: Model, capability: NativeCompactionCapability): Model {
  const continuation = (request: ModelRequest) => {
    if (
      request.nativeContext &&
      (capability.status !== "supported" ||
        request.nativeContext.window.scopeKey !== capability.scopeKey)
    )
      throw new Error("Native compaction context belongs to a different model scope");
    return { continuation: request.nativeContext };
  };
  return Object.freeze({
    providerId: model.providerId,
    modelId: model.modelId,
    displayName: model.displayName,
    properties: model.properties,
    optionSpecs: model.optionSpecs,
    options: model.options,
    nativeCompactionCapability: Object.freeze(capability),
    bind: (options) => withNativeCompaction(model.bind(options), capability),
    generateText: (request) =>
      runNativeWire(continuation(request), () => model.generateText(request)),
    streamText: (request) =>
      streamNativeWire(continuation(request), () => model.streamText(request)),
    ...(capability.status === "supported"
      ? {
          async compact(request) {
            const operation: NativeWireOperation = { create: capability, ...continuation(request) };
            const result = await runNativeWire(operation, () => model.generateText(request));
            if (!operation.result) return { status: "incomplete" as const, usage: result.usage };
            return { status: "compacted" as const, ...operation.result, usage: result.usage };
          },
        }
      : {}),
  } satisfies Model);
}
