import type { NativePointerActionResult } from "./native-helper-v2.js";

export interface RuntimeV2Bridge {
  handleVisualOnlyTool(
    toolName: string,
    args: unknown,
    context: unknown,
  ): { content: Array<{ type: string; text: string }> } | { blockedRemote: true } | null;
  beforeAndRun<T>(
    toolName: string,
    args: unknown,
    context: unknown,
    runAction: (yieldSignal?: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<NativePointerActionResult<T>>;
  recordObservation(context: unknown, result: unknown): void;
  clearSession(context: unknown): void;
  dispose(): Promise<void>;
}

export declare function createRuntimeV2Bridge(options?: Record<string, unknown>): RuntimeV2Bridge;
