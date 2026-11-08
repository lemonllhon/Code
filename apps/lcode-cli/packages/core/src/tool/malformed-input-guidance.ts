import type { JsonSchema } from "@lcode/contracts";

const MAX_REQUIRED_FIELDS = 6;
const MAX_FIELD_NAME_LENGTH = 48;
const SCHEMA_TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);

export function malformedInputSchemaGuidance(schema: JsonSchema): string {
  if (!Array.isArray(schema.required)) return "";
  const properties = schema.properties;
  const fields = schema.required
    .filter((name): name is string => typeof name === "string")
    .slice(0, MAX_REQUIRED_FIELDS)
    .map((name) => {
      const field =
        properties && typeof properties === "object" && !Array.isArray(properties)
          ? (properties as Record<string, unknown>)[name]
          : undefined;
      const type =
        field &&
        typeof field === "object" &&
        "type" in field &&
        typeof field.type === "string" &&
        SCHEMA_TYPES.has(field.type)
          ? field.type
          : "value";
      return `${JSON.stringify(name.slice(0, MAX_FIELD_NAME_LENGTH))} (${type})`;
    });
  // 只描述 schema，不拿解析失败的 {} 占位做缺参判断，也不回显参数值、默认值或描述正文。
  return fields.length
    ? ` Required top-level fields from the tool schema: ${fields.join(", ")}.`
    : "";
}
