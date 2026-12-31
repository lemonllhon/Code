export interface NativeCuaHelperV2ProbeResult {
  available: boolean;
  protocol: string | null;
  version: string | null;
  features: string[];
  fallbackToLegacyHelper: boolean;
  reason?: string;
}

export interface NativePointerLeaseBeginResult {
  leaseId: number;
  originBefore: { x: number; y: number };
  userDelta: { x: number; y: number };
  yieldedToHuman: boolean;
}

export interface NativePointerLeaseEndResult {
  yieldedToHuman: boolean;
  restored: boolean;
  restoredTo: { x: number; y: number };
  userDelta: { x: number; y: number };
}

export interface NativePointerActionResult<T> {
  yieldedToHuman: boolean;
  result: T | undefined;
  dispatched?: boolean;
  reason?: "pointer_lease_busy";
}

export interface NativeCuaHelperV2Client {
  readonly available: boolean;
  shouldGuardTool(toolName: string, args?: Record<string, unknown>): boolean;
  call(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<unknown>;
  beginPointerLease(): Promise<NativePointerLeaseBeginResult | null>;
  endPointerLease(params: {
    leaseId: number;
    restore: boolean;
    expectedTarget?: { x: number; y: number };
  }): Promise<NativePointerLeaseEndResult | null>;
  guardPointerAction<T>(
    toolName: string,
    args: Record<string, unknown> | undefined,
    expectedPoint: [number, number] | null,
    runAction: (signal?: AbortSignal) => Promise<T>,
    options?: { signal?: AbortSignal },
  ): Promise<NativePointerActionResult<T>>;
  dispose(): Promise<void>;
}

export declare function probeNativeCuaHelperV2(options?: {
  binaryPath?: string;
  timeoutMs?: number;
}): Promise<NativeCuaHelperV2ProbeResult>;

export declare function createNativeCuaHelperV2Client(options?: {
  binaryPath?: string;
  timeoutMs?: number;
  platform?: NodeJS.Platform;
}): NativeCuaHelperV2Client;
