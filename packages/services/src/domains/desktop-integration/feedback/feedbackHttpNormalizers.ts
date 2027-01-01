import type { FeedbackDeviceInfo } from "@lcode/shared";

export function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function toStableNumericId(value: unknown, fallbackId: number): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  const text = readString(value);
  if (!text) {
    return fallbackId;
  }
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) >>> 0;
  }
  return hash || fallbackId;
}

export function normalizeFeedbackTime(
  value: number | string | null | undefined,
  fallback?: string,
): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value * 1000).toISOString();
  }
  const stringValue = readString(value);
  if (!stringValue) {
    return fallback ?? new Date().toISOString();
  }
  if (/^\d+$/.test(stringValue)) {
    return new Date(Number(stringValue) * 1000).toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(stringValue) && !/(?:Z|[+-]\d{2}:?\d{2})$/.test(stringValue)) {
    return `${stringValue}Z`;
  }
  return stringValue;
}

export function environmentToDeviceInfo(
  environment: Record<string, unknown> | null | undefined,
): FeedbackDeviceInfo | null {
  if (!environment) return null;
  const device: FeedbackDeviceInfo = {};
  assignDeviceString(device, "appVersion", environment.app_version);
  assignDeviceString(device, "buildCommitId", environment.build_commit_id);
  assignDeviceString(device, "buildTime", environment.build_time);
  assignDeviceString(device, "electronVersion", environment.electron_version);
  assignDeviceString(device, "nodeVersion", environment.node_version);
  assignDeviceString(device, "osType", environment.os_type);
  assignDeviceString(device, "osPlatform", environment.os_platform ?? environment.os_category);
  assignDeviceString(device, "osRelease", environment.os_release);
  assignDeviceString(device, "osVersion", environment.os_version);
  assignDeviceString(device, "osArch", environment.os_arch);
  assignDeviceString(device, "agentProvider", environment.agent_provider);
  assignDeviceString(device, "agentFramework", environment.agent_framework);
  assignDeviceString(device, "agentModel", environment.agent_model);
  assignDeviceString(device, "agentModelDisplay", environment.agent_model_display);
  const optionCount = environment.agent_model_option_count;
  if (typeof optionCount === "number") {
    device.agentModelOptionCount = optionCount;
  }
  const preview = environment.agent_model_options_preview;
  if (Array.isArray(preview)) {
    device.agentModelOptionsPreview = preview.filter(
      (item): item is string => typeof item === "string",
    );
  }
  return Object.keys(device).length > 0 ? device : null;
}

function assignDeviceString(
  target: FeedbackDeviceInfo,
  key: keyof FeedbackDeviceInfo,
  value: unknown,
): void {
  const stringValue = readString(value);
  if (stringValue) {
    (target as Record<string, unknown>)[key] = stringValue;
  }
}
