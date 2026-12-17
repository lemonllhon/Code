import { z } from "zod";

export const LSP_MAX_OFFSET = 10_000;
export const lspOperations = [
  "goToDefinition",
  "goToTypeDefinition",
  "findReferences",
  "goToImplementation",
  "hover",
  "diagnostics",
  "documentSymbol",
  "workspaceSymbol",
  "incomingCalls",
  "outgoingCalls",
  "supertypes",
  "subtypes",
  "impact",
  "goToDeclaration",
  "signatureHelp",
  "listMembers",
  "previewRename",
  "codeActions",
  "workspaceDiagnostics",
] as const;
// shared 也被 OAuth Worker 引用，未使用的 LSP Zod schema 需标记 /* @__PURE__ */ 避免进入 Worker 产物。
export const lspOperationSchema = /* @__PURE__ */ z.enum(lspOperations);
export type LspOperation = z.infer<typeof lspOperationSchema>;
export const lspServerSchema = /* @__PURE__ */ (() =>
  z.strictObject({
    id: z.string().trim().min(1).max(128),
    command: z.string().min(1),
    args: z.array(z.string()).max(64),
    extensions: z.record(z.string().regex(/^\.[a-z0-9_-]+$/), z.string().trim().min(1)),
  }))();
export type LspServer = z.infer<typeof lspServerSchema>;
export const lspQuerySchema = /* @__PURE__ */ (() =>
  z
    .strictObject({
      operation: lspOperationSchema,
      acceptPositionlessWorkspaceSymbol: z.literal(true).optional(),
      includeSourceHash: z.literal(true).optional(),
      filePath: z.string().min(1).max(32768),
      position: z.strictObject({ line: z.int().nonnegative(), character: z.int().nonnegative() }),
      explicitCharacter: z.boolean().optional(),
      query: z.string().min(1).max(128).optional(),
      symbolName: z.string().min(1).max(256).optional(),
      offset: z.int().nonnegative().max(LSP_MAX_OFFSET).optional(),
      scanLeaseId: z.string().min(1).max(128).optional(),
    })
    .refine(
      (req) => !req.acceptPositionlessWorkspaceSymbol || req.operation === "workspaceSymbol",
    ))();
export const lspCapabilitiesRequestSchema = /* @__PURE__ */ (() =>
  z
    .strictObject({
      negotiate: z.literal(true).optional(),
      acceptPositionlessWorkspaceSymbol: z.literal(true).optional(),
      acceptTailwind: z.literal(true).optional(),
      acceptAgentQueries: z.literal(true).optional(),
      acceptOffset: z.literal(true).optional(),
      acceptScanLease: z.literal(true).optional(),
    })
    .refine(
      (req) =>
        (!req.acceptPositionlessWorkspaceSymbol &&
          !req.acceptOffset &&
          !req.acceptScanLease &&
          !req.acceptTailwind &&
          !req.acceptAgentQueries) ||
        req.negotiate === true,
    ))();
export type LspCapabilitiesRequest = z.infer<typeof lspCapabilitiesRequestSchema>;
// 客户端解析目标 capabilities 采用非严格对象，确保未来版本新增能力布尔位时旧客户端不会因未知键整体隐藏 LSP。
export const lspCapabilitiesSchema = /* @__PURE__ */ (() =>
  z.object({
    version: z.literal(1),
    extensions: z.array(z.string().min(2)).max(256),
    supportsBatch: z.boolean().optional(),
    supportsExplicitCharacter: z.boolean().optional(),
    supportsPositionlessWorkspaceSymbol: z.boolean().optional(),
    supportsTailwind: z.boolean().optional(),
    supportsAgentQueries: z.boolean().optional(),
    supportsOffset: z.boolean().optional(),
    supportsScanLease: z.boolean().optional(),
  }))();
export const lspBatchQueryItemSchema = /* @__PURE__ */ (() =>
  z.strictObject({
    operation: lspOperationSchema,
    position: z.strictObject({ line: z.int().nonnegative(), character: z.int().nonnegative() }),
    explicitCharacter: z.boolean().optional(),
    query: z.string().min(1).max(128).optional(),
    symbolName: z.string().min(1).max(256).optional(),
    offset: z.int().nonnegative().max(LSP_MAX_OFFSET).optional(),
  }))();
export const lspBatchQuerySchema = /* @__PURE__ */ (() =>
  z
    .strictObject({
      filePath: z.string().min(1).max(32768),
      includeSourceHash: z.literal(true).optional(),
      acceptPositionlessWorkspaceSymbol: z.literal(true).optional(),
      items: z.array(lspBatchQueryItemSchema).min(1).max(8),
    })
    .refine(
      (req) =>
        !req.acceptPositionlessWorkspaceSymbol ||
        req.items.some((item) => item.operation === "workspaceSymbol"),
    ))();
const cursor = /* @__PURE__ */ (() =>
  z.strictObject({ line: z.int().positive(), character: z.int().positive() }))();
const range = /* @__PURE__ */ (() =>
  z
    .strictObject({ start: cursor, end: cursor })
    .refine(
      ({ start, end }) =>
        end.line > start.line || (end.line === start.line && end.character >= start.character),
    ))();
export function isRelativeLspPath(path: string) {
  return !/^(?:[a-z][a-z\d+.-]*:|[/\\])/iu.test(path) && !path.split(/[/\\]/u).includes("..");
}

const diagnostic = /* @__PURE__ */ (() =>
  z.strictObject({
    range,
    severity: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    message: z.string().max(1024),
    source: z.string().max(80).optional(),
    code: z.string().max(80).optional(),
  }))();
export type LspDiagnostic = z.infer<typeof diagnostic>;

export const lspResultSchema = /* @__PURE__ */ (() =>
  z
    .strictObject({
      operation: lspOperationSchema,
      sourceHash: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      version: z.int().positive().optional(),
      diagnostics: z.array(diagnostic).max(50).optional(),
      preview: z
        .strictObject({
          text: z.string().max(4096),
          patch: z.string().max(16000).optional(),
          digest: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .optional(),
          files: z
            .array(
              z.strictObject({
                file_path: z.string().min(1).max(1024).refine(isRelativeLspPath),
                before: z.string().regex(/^[a-f0-9]{64}$/),
                after: z.string().regex(/^[a-f0-9]{64}$/),
              }),
            )
            .max(20),
        })
        .optional(),
      workspace: z
        .strictObject({
          scope: z.enum(["workspace", "files", "impact"]),
          files: z.array(z.string().min(1).max(1024).refine(isRelativeLspPath)).max(200),
          items: z
            .array(
              diagnostic.extend({
                file_path: z.string().min(1).max(1024).refine(isRelativeLspPath),
              }),
            )
            .max(100),
          comparison: z
            .strictObject({
              added: z.int().nonnegative(),
              existing: z.int().nonnegative(),
              resolved: z.int().nonnegative(),
            })
            .optional(),
        })
        .optional(),
      status: z.enum(["ok", "empty", "partial"]),
      locations: z
        .array(
          z.strictObject({
            file_path: z.string().min(1).max(32768).refine(isRelativeLspPath),
            name: z.string().max(256).optional(),
            kind: z.string().max(40).optional(),
            relation: z
              .enum(["caller", "callee", "supertype", "subtype", "reference", "implementation"])
              .optional(),
            range: range.optional(),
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
            "workspace_incomplete",
            "request_limit",
            "unsupported",
          ]),
        )
        .max(7)
        .optional(),
    })
    .refine(
      ({
        status,
        locations,
        diagnostics,
        hover,
        preview,
        workspace,
        truncated,
        omitted,
        reasons,
      }) => {
        if (status === "partial") return true;
        const found = Boolean(
          locations?.length ||
          hover?.text ||
          diagnostics?.length ||
          preview?.text ||
          workspace?.items.length,
        );
        return !truncated && omitted === 0 && !reasons?.length && (status === "ok") === found;
      },
    )
    .refine((value) => {
      if (
        value.preview ||
        value.workspace ||
        ["previewRename", "codeActions", "workspaceDiagnostics"].includes(value.operation)
      ) {
        if (
          value.hover !== undefined ||
          value.locations ||
          value.diagnostics ||
          value.version !== undefined
        )
          return false;
        return value.operation === "workspaceDiagnostics"
          ? !!value.workspace && !value.preview
          : ["previewRename", "codeActions"].includes(value.operation) &&
              !!value.preview &&
              !value.workspace;
      }
      if (value.operation === "diagnostics")
        return (
          value.version !== undefined &&
          value.diagnostics !== undefined &&
          value.locations === undefined &&
          value.hover === undefined
        );
      if (value.diagnostics !== undefined || value.version !== undefined) return false;
      return ["hover", "signatureHelp", "listMembers"].includes(value.operation)
        ? value.hover !== undefined && value.locations === undefined
        : value.locations !== undefined && value.hover === undefined;
    })
    .refine(
      (value) =>
        value.operation === "workspaceSymbol" ||
        !value.locations ||
        value.locations.every((location) => location.range !== undefined),
    ))();
export type LspResult = z.infer<typeof lspResultSchema>;

export const lspBatchItemOutcomeSchema = /* @__PURE__ */ (() =>
  z.union([
    z.strictObject({ ok: z.literal(true), result: lspResultSchema }),
    z.strictObject({
      ok: z.literal(false),
      code: z.enum([
        "unsupported_operation",
        "invalid_position",
        "unavailable",
        "timeout",
        "busy",
        "server_error",
      ]),
    }),
  ]))();
export const lspBatchResultSchema = /* @__PURE__ */ (() =>
  z.array(lspBatchItemOutcomeSchema).min(1).max(8))();

// 批量组合仅存在于工具响应中，原生端口不接受嵌套查询结果。
export const lspToolResultSchema = /* @__PURE__ */ (() =>
  lspResultSchema.safeExtend({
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
              "server_error",
            ]),
          }),
        ]),
      )
      .min(1)
      .max(7)
      .optional(),
  }))();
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

export const lspScanLeaseRequestSchema = /* @__PURE__ */ (() =>
  z.strictObject({
    scanLeaseIds: z.array(z.string().min(1).max(128)).min(1).max(256),
  }))();
export type LspScanLeaseRequest = z.infer<typeof lspScanLeaseRequestSchema>;

export const lspQueryMetaSchema = /* @__PURE__ */ (() =>
  z.strictObject({
    serverId: z.string().min(1).max(128),
    reused: z.boolean(),
    batchMode: z.enum(["single", "shared-open"]).optional(),
  }))();

export const lspDeliveryEnvelopeSchema = /* @__PURE__ */ (() =>
  z.strictObject({
    $lspDelivery: z.literal(true),
    result: lspResultSchema,
    meta: lspQueryMetaSchema.optional(),
    canonicalFilePath: z.string().min(1).max(1024).refine(isRelativeLspPath).optional(),
    hasLease: z.boolean(),
  }))();
export type LspDeliveryEnvelope = z.infer<typeof lspDeliveryEnvelopeSchema>;

export * from "./lspText.js";
