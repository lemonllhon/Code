export interface NativeCuaHelperV2ProbeResult {
  available: boolean;
  protocol: string | null;
  version: string | null;
  features: string[];
  fallbackToLegacyHelper: boolean;
  reason?: string;
}

export declare function probeNativeCuaHelperV2(options?: {
  binaryPath?: string;
  timeoutMs?: number;
}): Promise<NativeCuaHelperV2ProbeResult>;
