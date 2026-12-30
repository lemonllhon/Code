import type {
  CuaAssistantCapabilities,
  CuaConfirmedTargetReadResult,
  CuaPermissionState,
  CuaPermissionStatus,
  CuaPermissionStatusQueryOptions,
  CuaPermissionStatusResult,
  CuaPermissionRestartOptions,
  CuaPermissionRestartResult,
  CuaTargetWindowListResult,
  CuaTargetWindowSummary,
  ICuaPermissionService,
} from "./broker.d.ts";

export declare function isCuaPermissionStatusAvailable(
  result: CuaPermissionStatusResult | undefined,
): result is CuaPermissionStatus;

export declare function shouldRunCuaScreenCaptureProbe(
  state: CuaPermissionState | undefined,
  options?: CuaPermissionStatusQueryOptions & { includeFunctionalProbes?: boolean },
): boolean;

export type {
  CuaAssistantCapabilities,
  CuaConfirmedTargetReadResult,
  CuaPermissionState,
  CuaPermissionStatus,
  CuaPermissionStatusResult,
  CuaPermissionStatusQueryOptions,
  CuaPermissionRestartOptions,
  CuaPermissionRestartResult,
  CuaTargetWindowListResult,
  CuaTargetWindowSummary,
  ICuaPermissionService,
};
