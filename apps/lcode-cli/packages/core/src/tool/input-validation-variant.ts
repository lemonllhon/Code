import type { ToolEntry } from "./types.js";
import type { ToolInputValidationIssue } from "./tool-input-validation-issues.js";

type Schema = ToolEntry["inputSchema"];

/** 只投影已被原 validator 拒绝的错误，不参与参数接受或动作路由。 */
export function projectInputValidationVariant(
  schema: Schema,
  issues: readonly ToolInputValidationIssue[],
  input: unknown,
): { schema: Schema; issues: readonly ToolInputValidationIssue[] } {
  const unchanged = { schema, issues };
  if (!isRecord(schema) || !isRecord(input) || !Array.isArray(schema.oneOf)) return unchanged;
  const variants = schema.oneOf;
  if (variants.length < 2 || !variants.every(isRecord)) return unchanged;
  const union = issues.find(
    (issue) =>
      issue.code === "invalid_union" &&
      issue.path.length === 0 &&
      issue.errors.length === variants.length,
  );
  if (union?.code !== "invalid_union") return unchanged;
  const first = variants[0];
  if (!first || !isRecord(first.properties)) return unchanged;

  for (const key of Object.keys(first.properties)) {
    if (typeof input[key] !== "string" || !Object.hasOwn(input, key)) continue;
    const tags = variants.map((variant) => readRequiredTags(variant, key));
    if (tags.some((values) => !values)) continue;
    const seen = new Set<string>();
    let overlap = false;
    for (const values of tags)
      for (const value of values!) {
        if (seen.has(value)) overlap = true;
        seen.add(value);
      }
    if (overlap) continue;
    const selected = tags.findIndex((values) => values!.includes(input[key] as string));
    const selectedIssues = union.errors[selected];
    if (selected < 0 || !selectedIssues?.length) continue;
    // 根因：oneOf 的整包错误掩盖已知 action 的缺参；仅保留同源的当前分支错误。
    // 未知/重叠标签保留原错误，不能猜分支、更不能放宽 schema 或补造输入。
    return {
      schema: variants[selected] as Schema,
      issues: issues.flatMap((issue) => (issue === union ? selectedIssues : [issue])),
    };
  }
  return unchanged;
}

function readRequiredTags(schema: Record<string, unknown>, key: string): string[] | undefined {
  if (
    schema.type !== "object" ||
    !Array.isArray(schema.required) ||
    !schema.required.includes(key) ||
    !isRecord(schema.properties)
  )
    return undefined;
  const field = schema.properties[key];
  if (!isRecord(field)) return undefined;
  if (typeof field.const === "string") return [field.const];
  return Array.isArray(field.enum) &&
    field.enum.length > 0 &&
    field.enum.every((value): value is string => typeof value === "string")
    ? field.enum
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
