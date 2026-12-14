import type { Logger } from "@lcode/contracts";
import type { ToolEntry } from "./types.js";

interface NormalizeToolExecutionInputOptions {
  entry: ToolEntry;
  input: unknown;
  logger?: Logger;
  source: "initial" | "hook" | "permission";
}

export type RuntimeInputValidationIssue = Readonly<Record<string, unknown>>;

interface PreparedInitialToolExecutionInput {
  input: unknown;
  runtimeValidationIssues?: readonly RuntimeInputValidationIssue[];
}

type SafeParseResult<T = unknown> =
  | { success: true; data: T }
  | { success: false; error?: unknown };

interface SafeParseSchema<T = unknown> {
  safeParse(value: unknown): SafeParseResult<T>;
}

// Note: some model adapters and hook/broker paths can surface tool
// inputs as JSON strings instead of objects. We normalize safely here so bad
// input degrades into a recoverable validation error rather than crashing the
// executor before it can return a structured tool failure.
export function normalizeToolExecutionInput(options: NormalizeToolExecutionInputOptions): unknown {
  return prepareToolExecutionInput(options).input;
}

export function prepareInitialToolExecutionInput(
  options: Omit<NormalizeToolExecutionInputOptions, "source">,
): PreparedInitialToolExecutionInput {
  return prepareToolExecutionInput({ ...options, source: "initial" });
}

function prepareToolExecutionInput(
  options: NormalizeToolExecutionInputOptions,
): PreparedInitialToolExecutionInput {
  const jsonNormalized = stripNonNullableOptionalNulls(
    normalizeTopLevelJsonString(options.input, options),
    options.entry.inputSchema,
  );
  const runtimeSchema = asSafeParseSchema(options.entry.runtimeInputSchema);
  if (!runtimeSchema) {
    return { input: jsonNormalized };
  }

  const parsed = runtimeSchema.safeParse(jsonNormalized);
  if (!parsed.success) {
    // runtime schema 已经完成默认值、preprocess 和约束判断；失败时若只
    // 返回 raw input，后续 JSON Schema 会重新推导一份不完整且顺序不同的错误。
    const runtimeValidationIssues = readRuntimeValidationIssues(parsed.error);
    return {
      input: jsonNormalized,
      ...(runtimeValidationIssues.length === 0 ? {} : { runtimeValidationIssues }),
    };
  }

  return { input: parsed.data };
}

function normalizeTopLevelJsonString(
  input: unknown,
  options: NormalizeToolExecutionInputOptions,
): unknown {
  if (typeof input !== "string") {
    return input;
  }

  try {
    return JSON.parse(input);
  } catch {
    options.logger?.warn("Tool execution input JSON normalization failed", {
      event: "tool.input.normalize_failed",
      inputLength: input.length,
      module: "core.tool.input-normalization",
      source: options.source,
      status: "failed",
      toolName: options.entry.metadata.name,
    });
    return input;
  }
}

function asSafeParseSchema(value: unknown): SafeParseSchema | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const safeParse = (value as { safeParse?: unknown }).safeParse;
  return typeof safeParse === "function" ? ({ safeParse } as SafeParseSchema) : undefined;
}

function readRuntimeValidationIssues(error: unknown): RuntimeInputValidationIssue[] {
  if (!error || typeof error !== "object") return [];
  const issues = (error as { issues?: unknown }).issues;
  if (!Array.isArray(issues)) return [];
  return issues.filter(
    (issue): issue is RuntimeInputValidationIssue =>
      typeof issue === "object" && issue !== null && !Array.isArray(issue),
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonSchemaPropertyAllowsNull(prop: unknown): boolean {
  if (!isPlainRecord(prop)) return true;
  if (prop.type === "null" || prop.const === null) return true;
  if (Array.isArray(prop.type) && prop.type.includes("null")) return true;
  if (Array.isArray(prop.enum) && prop.enum.includes(null)) return true;
  if (Array.isArray(prop.oneOf) && prop.oneOf.some(jsonSchemaPropertyAllowsNull)) return true;
  if (Array.isArray(prop.anyOf) && prop.anyOf.some(jsonSchemaPropertyAllowsNull)) return true;
  return false;
}

/**
 * 根因：OpenAI Responses 等严格函数解码常对未使用的可选属性显式填入 `null`（如 `symbol_name: null`、`offset: null`），
 * 触发非 nullable JSON Schema / Zod 拒绝并消耗额外工具轮次。
 * 修复依据：仅对已声明、非必填且 JSON Schema 未显式允许 `"null"` 的顶层属性剥离 `null`；
 * 必填字段、显式 nullable 字段与未声明的未知字段保持原样交由下游严格校验。
 */
function stripNonNullableOptionalNulls(input: unknown, inputSchema: unknown): unknown {
  if (
    !isPlainRecord(input) ||
    !isPlainRecord(inputSchema) ||
    !isPlainRecord(inputSchema.properties)
  )
    return input;
  const properties = inputSchema.properties;
  const required = new Set(
    Array.isArray(inputSchema.required)
      ? inputSchema.required.filter((item): item is string => typeof item === "string")
      : [],
  );
  let mutated: Record<string, unknown> | undefined;
  for (const [key, val] of Object.entries(input)) {
    if (
      val === null &&
      !required.has(key) &&
      Object.prototype.hasOwnProperty.call(properties, key) &&
      !jsonSchemaPropertyAllowsNull(properties[key])
    ) {
      mutated ??= { ...input };
      delete mutated[key];
    }
  }
  return mutated ?? input;
}
