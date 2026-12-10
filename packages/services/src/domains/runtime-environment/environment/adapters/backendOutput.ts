import { valid } from "semver";

// 格式化展开后原适配器超过行数上限；仅搬出纯输出解析，不改变命令、校验或状态所有者。
export function lastOutputLine(output: string): string {
  const lines = output
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.at(-1) ?? "";
}

export function parseRemoteVersions(output: string): string[] {
  const trimmed = output.trim();
  const start = trimmed.indexOf("[");
  const end = trimmed.lastIndexOf("]");
  if (start < 0 || end <= start) throw new Error("mise ls-remote returned invalid JSON");
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed.slice(start, end + 1));
  } catch (error) {
    throw new Error(
      `mise ls-remote returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!Array.isArray(parsed)) throw new Error("mise ls-remote returned a non-array result");
  const versions: string[] = [];
  for (const item of parsed) {
    const value =
      typeof item === "string"
        ? item
        : item && typeof item === "object" && "version" in item
          ? item.version
          : undefined;
    if (typeof value === "string" && valid(value) === value) versions.push(value);
  }
  return [...new Set(versions)];
}
