import { list, number, record, type Json } from "./common.js";
import {
  objectToolSchema,
  mergeToolSchemaAlternatives,
  ToolSchemaCompatibilityError,
} from "@lcode/provider";

const MAX_SCHEMA_DEPTH = 32;
const SCALAR_FIELDS = [
  "description",
  "nullable",
  "pattern",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "minProperties",
  "maxProperties",
] as const;
const TYPES = new Set(["object", "array", "string", "number", "integer", "boolean"]);
const normalizeGeminiSchemaType = (item: unknown): unknown =>
  typeof item === "string" && (TYPES.has(item.toLowerCase()) || item.toLowerCase() === "null")
    ? item.toLowerCase()
    : item;

/** Google Code Assist 接受 OpenAPI 子集；原 JSON Schema 仍由工具执行入口校验。 */
export function googleToolSchema(root: Json): Json {
  const resolve = (ref: string): Json | undefined => {
    if (!ref.startsWith("#/")) return;
    let node: unknown = root;
    for (const segment of ref.slice(2).split("/")) {
      const key = segment.replaceAll("~1", "/").replaceAll("~0", "~");
      if (!node || typeof node !== "object" || !Object.hasOwn(node, key)) return;
      node = record(node)[key];
    }
    return node && typeof node === "object" && !Array.isArray(node) ? record(node) : undefined;
  };
  const walk = (value: unknown, depth: number, refs: ReadonlySet<string>): Json => {
    if (depth > MAX_SCHEMA_DEPTH) return { type: "object" };
    const schema = record(value);
    if (typeof schema.$ref === "string") {
      const target = resolve(schema.$ref);
      if (!target || refs.has(schema.$ref)) return { type: "object" };
      const { $ref, ...siblings } = schema;
      return walk({ ...target, ...siblings }, depth + 1, new Set([...refs, $ref]));
    }
    if (Array.isArray(schema.allOf)) {
      const { allOf, ...merged } = schema;
      for (const branch of allOf) {
        for (const [key, item] of Object.entries(walk(branch, depth + 1, refs))) {
          if (key === "properties")
            merged.properties = { ...record(merged.properties), ...record(item) };
          else if (key === "required")
            merged.required = [...new Set([...list(merged.required), ...list(item)])];
          else if (merged[key] === undefined) merged[key] = item;
        }
      }
      return walk(merged, depth + 1, refs);
    }
    for (const key of ["anyOf", "oneOf"]) {
      if (!Array.isArray(schema[key])) continue;
      const branches = list(schema[key]).map(record);
      const nonNull = branches
        .filter((branch) => normalizeGeminiSchemaType(branch.type) !== "null")
        .map((branch) => walk(branch, depth + 1, refs));
      const merged = mergeToolSchemaAlternatives(nonNull);
      // 真正的联合必须保留全部动作；nullable 只剥离 null，不能取第一个有效分支。
      const objects =
        nonNull.length > 1 &&
        nonNull.every((branch) => branch.type === "object" || branch.properties);
      if (nonNull.length > 1 && !objects && merged.anyOf)
        throw new ToolSchemaCompatibilityError("Google cannot represent this mixed union");
      const out = nonNull.length
        ? walk(objects ? objectToolSchema({ ...schema, [key]: nonNull }) : merged, depth + 1, refs)
        : { type: "string" };
      if (schema.description !== undefined && out.description === undefined)
        out.description = schema.description;
      if (branches.some((branch) => normalizeGeminiSchemaType(branch.type) === "null"))
        out.nullable = true;
      out.type ??= "string";
      return out;
    }
    const out: Json = {};
    for (const key of SCALAR_FIELDS) if (schema[key] !== undefined) out[key] = schema[key];
    const rawTypes = Array.isArray(schema.type) ? schema.type : [schema.type];
    const types = rawTypes.map(normalizeGeminiSchemaType);
    if (types.filter((type) => typeof type === "string" && TYPES.has(type)).length > 1)
      throw new ToolSchemaCompatibilityError("Google cannot represent this mixed type union");
    const type = types.find((item) => typeof item === "string" && TYPES.has(item));
    if (type) out.type = type;
    if (types.includes("null")) out.nullable = true;
    // 只在 Schema 节点过滤关键字；properties 内同名参数是用户数据，必须保留。
    if (schema.properties && typeof schema.properties === "object")
      out.properties = Object.fromEntries(
        Object.entries(record(schema.properties)).map(([key, item]) => [
          key,
          walk(item, depth + 1, refs),
        ]),
      );
    if (schema.items !== undefined) out.items = walk(schema.items, depth + 1, refs);
    if (
      Array.isArray(schema.enum) &&
      schema.enum.length &&
      schema.enum.every((item) => typeof item === "string")
    )
      // Antigravity 拒绝空白枚举；原始工具输入仍由本地 schema 校验。
      if (schema.enum.some((value) => value.trim()))
        out.enum = schema.enum.filter((value) => value.trim());
    if (typeof schema.const === "string" && schema.const.trim()) out.enum = [schema.const];
    // Magpie 65cb76ca2：Google 的 enum 只能约束字符串，数组枚举放入发送副本的 items。
    if (out.type === "array" && out.enum) {
      const items = record(out.items);
      if (out.items && items.enum === undefined && (!items.type || items.type === "string"))
        out.items = { ...items, type: "string", enum: out.enum };
      delete out.enum;
    }
    for (const [exclusive, inclusive, bound] of [
      ["exclusiveMinimum", "minimum", Math.max],
      ["exclusiveMaximum", "maximum", Math.min],
    ] as const) {
      const value = number(schema[exclusive]);
      if (value !== undefined) out[inclusive] = bound(number(schema[inclusive]) ?? value, value);
    }
    for (const key of ["required", "propertyOrdering"]) {
      const names = list(schema[key]).filter(
        (name) => typeof name === "string" && Object.hasOwn(record(out.properties), name),
      );
      if (names.length) out[key] = [...new Set(names)];
    }
    out.type ??= out.properties
      ? "object"
      : out.items
        ? "array"
        : out.enum || out.nullable
          ? "string"
          : undefined;
    if (out.type === undefined) delete out.type;
    return out;
  };
  return walk(root, 0, new Set());
}
