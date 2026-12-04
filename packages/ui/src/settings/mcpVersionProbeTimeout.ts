export function readMcpVersionProbeTimeout(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error("versionProbeTimeoutMs must be a positive integer");
  }
  return String(value);
}

/** 仅用于从磁盘已有配置打开表单：非法值回退空串，避免手改配置导致整个设置页崩溃。 */
export function safeReadMcpVersionProbeTimeout(value: unknown): string {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    return "";
  }
  return String(value);
}

export function hasValidMcpVersionProbeTimeout(form: { versionProbeTimeoutMs: string }): boolean {
  const value = form.versionProbeTimeoutMs.trim();
  return !value || (Number.isSafeInteger(Number(value)) && Number(value) > 0);
}

export function parseMcpVersionProbeTimeout(value: string): number | undefined {
  if (!hasValidMcpVersionProbeTimeout({ versionProbeTimeoutMs: value })) {
    throw new Error("versionProbeTimeoutMs must be a positive integer");
  }
  return value.trim() ? Number(value) : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasValidMcpHeadersJson(form: { type: string; headers: string }): boolean {
  if (form.type === "stdio" || !form.headers.trim()) return true;
  try {
    const parsed = JSON.parse(form.headers) as unknown;
    return (
      isPlainRecord(parsed) && Object.values(parsed).every((value) => typeof value === "string")
    );
  } catch {
    return false;
  }
}

export function hasValidMcpOAuthJson(form: { type: string; oauth?: string }): boolean {
  if (form.type === "stdio" || !form.oauth?.trim()) return true;
  try {
    return isPlainRecord(JSON.parse(form.oauth) as unknown);
  } catch {
    return false;
  }
}
