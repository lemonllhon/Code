export function readMcpVersionProbeTimeout(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error("versionProbeTimeoutMs must be a positive integer");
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
