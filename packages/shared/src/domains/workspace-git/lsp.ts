import { z } from "zod";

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
  z.strictObject({
    operation: lspOperationSchema,
    includeSourceHash: z.literal(true).optional(),
    filePath: z.string().min(1).max(32768),
    position: z.strictObject({ line: z.int().nonnegative(), character: z.int().nonnegative() }),
    explicitCharacter: z.boolean().optional(),
    query: z.string().min(1).max(128).optional(),
    symbolName: z.string().min(1).max(256).optional(),
  }))();
export const lspCapabilitiesSchema = /* @__PURE__ */ (() =>
  z.strictObject({
    version: z.literal(1),
    extensions: z.array(z.string().min(2)).max(256),
    supportsBatch: z.boolean().optional(),
    supportsExplicitCharacter: z.boolean().optional(),
  }))();
export const lspBatchQueryItemSchema = /* @__PURE__ */ (() =>
  z.strictObject({
    operation: lspOperationSchema,
    position: z.strictObject({ line: z.int().nonnegative(), character: z.int().nonnegative() }),
    explicitCharacter: z.boolean().optional(),
    query: z.string().min(1).max(128).optional(),
    symbolName: z.string().min(1).max(256).optional(),
  }))();
export const lspBatchQuerySchema = /* @__PURE__ */ (() =>
  z.strictObject({
    filePath: z.string().min(1).max(32768),
    includeSourceHash: z.literal(true).optional(),
    items: z.array(lspBatchQueryItemSchema).min(1).max(8),
  }))();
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
      code: z.enum(["unsupported_operation", "invalid_position", "unavailable", "timeout", "busy"]),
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

const PATH_PROSE_STOPWORDS = new Set([
  "and",
  "or",
  "uses",
  "from",
  "in",
  "to",
  "at",
  "by",
  "for",
  "of",
  "with",
  "is",
  "are",
  "was",
  "were",
  "has",
  "have",
  "not",
  "but",
  "on",
  "as",
  "imports",
  "requires",
  "exports",
  "found",
  "missing",
  "cannot",
  "see",
]);

function isPathStopChar(ch: string): boolean {
  return (
    ch <= " " ||
    ch === '"' ||
    ch === "'" ||
    ch === "`" ||
    ch === "<" ||
    ch === ">" ||
    ch === "(" ||
    ch === ")" ||
    ch === "[" ||
    ch === "]" ||
    ch === "{" ||
    ch === "}" ||
    ch === "," ||
    ch === ";" ||
    ch === "/" ||
    ch === "\\"
  );
}

/** 从段起点扫描一个路径原子（允许内部平衡括号如 `(x86)`，不吞噬外层调用的闭合 `)` 或 `,` `;`）。 */
function scanPathToken(text: string, start: number): number {
  let i = start;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "(") {
      let j = i + 1;
      while (j < text.length && !isPathStopChar(text[j]!)) j++;
      if (j > i + 1 && text[j] === ")") {
        i = j + 1;
        continue;
      }
      break;
    }
    if (isPathStopChar(ch)) break;
    i++;
  }
  return i;
}

/** 扫描文件系统绝对路径主体：仅在明确通往下一级目录分隔符时允许有限空格（如 `Program Files (x86)/`、`project name/`），绝不跨空格吞噬后续正文。 */
function scanFilesystemPath(text: string, start: number): { end: number; sawSlash: boolean } {
  let pos = start;
  let lastEnd = start;
  let sawSlash = false;
  while (pos < text.length) {
    const tokenEnd = scanPathToken(text, pos);
    if (tokenEnd === pos) break;
    const segment = text.slice(pos, tokenEnd);
    pos = tokenEnd;
    lastEnd = pos;
    if (pos < text.length && (text[pos] === "/" || text[pos] === "\\")) {
      sawSlash = true;
      pos++;
      lastEnd = pos;
      continue;
    }
    if (pos < text.length && text[pos] === " " && !/\.[a-z]{1,6}$/iu.test(segment)) {
      let probe = pos;
      let bridged = false;
      for (let words = 0; words < 2 && probe < text.length && text[probe] === " "; words++) {
        const nextStart = probe + 1;
        const first = text[nextStart];
        if (!first || first === "@" || first === ".") break;
        const nextEnd = scanPathToken(text, nextStart);
        if (nextEnd === nextStart) break;
        const word = text.slice(nextStart, nextEnd);
        if (PATH_PROSE_STOPWORDS.has(word.toLowerCase())) break;
        probe = nextEnd;
        if (probe < text.length && (text[probe] === "/" || text[probe] === "\\")) {
          sawSlash = true;
          pos = probe + 1;
          lastEnd = pos;
          bridged = true;
          break;
        }
      }
      if (bridged) continue;
    }
    break;
  }
  return { end: lastEnd, sawSlash };
}

/** 仅脱敏绝对路径、UNC 路径与带协议 URI 片段，保留相对路径、scoped 包名、XML/JSX 闭合标签与后续普通文本。 */
export function redactLspDiagnosticText(
  value: string,
  isLabel = false,
): { text: string; redacted: boolean } {
  // 根因：旧正则用贪婪通配跨空格匹配到行尾斜杠，导致吞噬后续 `@scope/pkg` 与 `./relative`，并在 `(x86)` 截断、对 `</opt/...>` 漏匹配。
  // 修复依据：改为线性扫描器：URI 与文件系统路径分段扫描，`<` 后仅脱敏多段 POSIX 路径（保留 `</summary>`），目录空格仅在直达下一斜杠时放行。
  const startPattern =
    /(?:jar:)?[a-z][a-z\d+.-]*:\/\/|\\\\[^\s"'`<>()[\]{},;/\\]+[/\\]|(?<![\p{L}\p{N}_.-])[a-z]:[/\\]|(?<![\p{L}\p{N}_.-])\/(?![/*\s"'`<>()[\]{}])/giu;
  let cursor = 0;
  let out = "";
  let redacted = false;
  for (let match = startPattern.exec(value); match; match = startPattern.exec(value)) {
    const matchStart = match.index;
    const prefix = match[0];
    let end = matchStart + prefix.length;
    if (prefix.includes("://")) {
      while (end < value.length && !/[\s"'`<>()[\]{}]/u.test(value[end]!)) end++;
    } else {
      const scanned = scanFilesystemPath(value, end);
      end = scanned.end;
      // 紧跟 `<` 的单段 `/tag` 属于 XML/JSX 闭合标签（如 `</summary>`），不误判为 POSIX 路径；多段 `</opt/dir/file.ts>` 正常脱敏。
      if (prefix === "/" && matchStart > 0 && value[matchStart - 1] === "<" && !scanned.sawSlash) {
        startPattern.lastIndex = matchStart + 1;
        continue;
      }
    }
    while (
      end > matchStart + prefix.length + 1 &&
      value[end - 1] === "." &&
      !/[/\\.]/u.test(value[end - 2]!)
    ) {
      end--;
    }
    if (isLabel) return { text: "[path redacted]", redacted: true };
    out += value.slice(cursor, matchStart) + "[path redacted]";
    cursor = end;
    redacted = true;
    startPattern.lastIndex = end;
  }
  if (!redacted) return { text: value, redacted: false };
  return { text: out + value.slice(cursor), redacted: true };
}
