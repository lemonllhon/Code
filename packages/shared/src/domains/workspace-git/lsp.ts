import { z } from "zod";

export const lspOperations = [
  "goToDefinition",
  "findReferences",
  "goToImplementation",
  "hover",
  "diagnostics",
  "incomingCalls",
  "outgoingCalls",
  "supertypes",
  "subtypes",
  "impact",
] as const;
export const lspOperationSchema = z.enum(lspOperations);
export type LspOperation = z.infer<typeof lspOperationSchema>;
export const lspServerSchema = z.strictObject({
  id: z.string().trim().min(1).max(128),
  command: z.string().min(1),
  args: z.array(z.string()).max(64),
  extensions: z.record(z.string().regex(/^\.[a-z0-9_-]+$/), z.string().trim().min(1)),
});
export type LspServer = z.infer<typeof lspServerSchema>;
export const lspQuerySchema = z.strictObject({
  operation: lspOperationSchema,
  includeSourceHash: z.literal(true).optional(),
  filePath: z.string().min(1).max(32768),
  position: z.strictObject({ line: z.int().nonnegative(), character: z.int().nonnegative() }),
});
export const lspCapabilitiesSchema = z.strictObject({
  version: z.literal(1),
  extensions: z.array(z.string().min(2)).max(256),
});
const cursor = z.strictObject({ line: z.int().positive(), character: z.int().positive() });
const range = z
  .strictObject({ start: cursor, end: cursor })
  .refine(
    ({ start, end }) =>
      end.line > start.line || (end.line === start.line && end.character >= start.character),
  );
export function isRelativeLspPath(path: string) {
  return !/^(?:[a-z][a-z\d+.-]*:|[/\\])/iu.test(path) && !path.split(/[/\\]/u).includes("..");
}

const diagnostic = z.strictObject({
  range,
  severity: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  message: z.string().max(1024),
  source: z.string().max(80).optional(),
  code: z.string().max(80).optional(),
});
export type LspDiagnostic = z.infer<typeof diagnostic>;

export const lspResultSchema = z
  .strictObject({
    operation: lspOperationSchema,
    sourceHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    version: z.int().positive().optional(),
    diagnostics: z.array(diagnostic).max(50).optional(),
    status: z.enum(["ok", "empty", "partial"]),
    locations: z
      .array(
        z.strictObject({
          file_path: z.string().min(1).max(32768).refine(isRelativeLspPath),
          name: z.string().max(256).optional(),
          relation: z
            .enum(["caller", "callee", "supertype", "subtype", "reference", "implementation"])
            .optional(),
          range,
        }),
      )
      .max(100)
      .optional(),
    hover: z
      .strictObject({ text: z.string().max(16000), range: range.optional() })
      .nullable()
      .optional(),
    truncated: z.boolean(),
    omitted: z.int().nonnegative(),
    reasons: z
      .array(
        z.enum([
          "output_limit",
          "location_limit",
          "scope_filtered",
          "rust_workspace_incomplete",
          "request_limit",
          "unsupported",
        ]),
      )
      .max(6)
      .optional(),
  })
  .refine(({ status, locations, diagnostics, hover, truncated, omitted, reasons }) => {
    if (status === "partial") return true;
    const found = Boolean(locations?.length || hover?.text || diagnostics?.length);
    return !truncated && omitted === 0 && !reasons?.length && (status === "ok") === found;
  })
  .refine((value) => {
    if (value.operation === "diagnostics")
      return (
        value.version !== undefined &&
        value.diagnostics !== undefined &&
        value.locations === undefined &&
        value.hover === undefined
      );
    if (value.diagnostics !== undefined || value.version !== undefined) return false;
    return value.operation === "hover"
      ? value.hover !== undefined && value.locations === undefined
      : value.locations !== undefined && value.hover === undefined;
  });
export type LspResult = z.infer<typeof lspResultSchema>;

// 批量组合仅存在于工具响应中，原生端口不接受嵌套查询结果。
export const lspToolResultSchema = lspResultSchema.safeExtend({
  additionalResults: z
    .array(
      z.union([
        lspResultSchema,
        z.strictObject({
          operation: lspOperationSchema,
          error: z.enum([
            "unsupported_operation",
            "invalid_position",
            "unavailable",
            "timeout",
            "busy",
          ]),
        }),
      ]),
    )
    .min(1)
    .max(7)
    .optional(),
});
export type LspToolResult = z.infer<typeof lspToolResultSchema>;

// shared 也被 OAuth Worker 引用，未使用的进程协议不能引入顶层初始化副作用。
export const lcodeLspConnectionsChangedSchema = /* @__PURE__ */ (() => {
  const path = z
    .string()
    .min(1)
    .max(32768)
    .refine((value) => !value.includes("\0"));
  return z.strictObject({
    sequence: z.number().int().positive(),
    connections: z
      .array(
        z.strictObject({
          root: path,
          serverId: z.string().min(1).max(128),
          workspaceIdentity: path.optional(),
          remoteSessionId: z.string().min(1).max(512).optional(),
        }),
      )
      .max(4096),
  });
})();
export type LCodeLspConnectionsChanged = z.infer<typeof lcodeLspConnectionsChangedSchema>;
