import { fileURLToPath } from "node:url";
import { redactLspDiagnosticText, type LspResult } from "@lcode/shared";
import { isJavaNonProjectDiagnostic, isSameDocumentUri } from "./connection-status.js";
import type { LanguageConnection } from "./connection.js";
import { isRecord, LspError, malformed, range } from "./documents.js";

const MAX_DIAGNOSTICS = 50;
const MAX_MESSAGE = 1024;
const MAX_LABEL = 80;
const MAX_RESULT_BYTES = 64 * 1024;
const METADATA_RESERVE = 1024;
const TS_REQUEST = "typescript.tsserverRequest";
const TS_PHASES = [
  "syntacticDiagnosticsSync",
  "semanticDiagnosticsSync",
  "suggestionDiagnosticsSync",
];
type Diagnostic = NonNullable<LspResult["diagnostics"]>[number];
type Reason = NonNullable<LspResult["reasons"]>[number];

// 属于单次 didOpen，既允许项目就绪检查之前的推送，也允许等待期间的推送。
export class DocumentAnalysis {
  private report?: Record<string, unknown>;
  private waiter?: PromiseWithResolvers<void>;
  private failure?: LspError;

  constructor(
    readonly uri: string,
    readonly version: number,
    private readonly allowUnversioned = false,
  ) {}

  get hasReport(): boolean {
    return this.report !== undefined;
  }

  publish(params: unknown) {
    if (!isRecord(params) || !isSameDocumentUri(params.uri, this.uri)) return;
    // 根因：Eclipse JDT LS 在 textDocument/publishDiagnostics 中省略 version 字段，此前严格等值比较导致 Java diagnostics 恒超时 30s。
    // 修复依据：实测 JDT LS 连续多轮复用时 didClose 不产生幽灵空推送、每次 didOpen 均按当前正文发出唯一通知，故对显式声明 allowUnversionedPushDiagnostics 的内置服务接受缺失 version；任何错误显式版本及未声明服务仍严格拒绝。
    const versionMatched =
      params.version === this.version || (params.version === undefined && this.allowUnversioned);
    if (!versionMatched) return;
    this.report = params;
    this.waiter?.resolve();
  }

  close(error: LspError) {
    this.failure = error;
    this.report = undefined;
    this.waiter?.reject(error);
  }

  async wait(signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.report) {
      const ready = Promise.withResolvers<void>();
      this.waiter = ready;
      const abort = () => ready.reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      try {
        await ready.promise;
      } finally {
        this.waiter = undefined;
        signal.removeEventListener("abort", abort);
      }
    }
    signal.throwIfAborted();
    if (this.failure) throw this.failure;
    return this.report?.diagnostics;
  }
}

function tsPosition(value: unknown) {
  if (!isRecord(value) || typeof value.line !== "number" || typeof value.offset !== "number")
    return malformed();
  return { line: value.line - 1, character: value.offset - 1 };
}

function fromTypeScript(value: Record<string, unknown>) {
  const category = value.category;
  const severity =
    category === "error"
      ? 1
      : category === "warning"
        ? 2
        : category === "message"
          ? 3
          : category === "suggestion"
            ? 4
            : malformed();
  return {
    range: { start: tsPosition(value.startLocation), end: tsPosition(value.endLocation) },
    code: value.code,
    source: "ts",
    message: value.message,
    severity,
  };
}

// 根因：localeCompare 对等价 Unicode 序列（如 "é" U+00E9 与 "e\u0301"）返回 0，且在跨 OS/跨 locale 远控场景（如 macOS 客户端连 Linux SSH）可能排序分歧。
// 修复依据：采用与系统 locale 无关的纯 UTF-16 码元严格全序，保证服务端分页与客户端单调性校验跨平台完全一致。
function compareStringsStrict(a: string | undefined, b: string | undefined): number {
  if (a === b) return 0;
  if (a === undefined) return -1;
  if (b === undefined) return 1;
  return a < b ? -1 : 1;
}

function compareDiagnostics(a: Diagnostic, b: Diagnostic): number {
  return (
    a.range.start.line - b.range.start.line ||
    a.range.start.character - b.range.start.character ||
    a.range.end.line - b.range.end.line ||
    a.range.end.character - b.range.end.character ||
    a.severity - b.severity ||
    compareStringsStrict(a.source, b.source) ||
    compareStringsStrict(a.code, b.code) ||
    compareStringsStrict(a.message, b.message)
  );
}

interface ParsedDiagnosticEntry {
  item: Diagnostic;
  redacted: boolean;
  msgTruncated: boolean;
}

function diagnosticCoversPosition(
  span: Diagnostic["range"],
  position: { line: number; character: number },
): boolean {
  const startLine = span.start.line - 1;
  const startChar = span.start.character - 1;
  const endLine = span.end.line - 1;
  const endChar = span.end.character - 1;
  return (
    (position.line > startLine ||
      (position.line === startLine && position.character >= startChar)) &&
    (position.line < endLine || (position.line === endLine && position.character <= endChar))
  );
}

export class Report {
  private readonly entries: ParsedDiagnosticEntry[] = [];
  private readonly reasons = new Set<Reason>();
  private bytes = METADATA_RESERVE;

  constructor(
    private readonly offset = 0,
    private readonly matchPosition?: { line: number; character: number },
  ) {}

  private formatText(
    value: unknown,
    limit: number,
    isLabel = false,
  ): { text: string; redacted: boolean; truncated: boolean } {
    if (typeof value !== "string") return malformed();
    // 仅脱敏绝对路径、UNC 与带协议 URI，避免误杀 @scope/pkg 或 ./relative 模块导入错误。
    const { text, redacted } = redactLspDiagnosticText(value, isLabel);
    if (text.length <= limit) return { text, redacted, truncated: false };
    return {
      text: text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, ""),
      redacted,
      truncated: true,
    };
  }

  add(items: unknown, ts = false) {
    if (!Array.isArray(items)) return malformed();
    for (const raw of items) {
      if (!isRecord(raw)) return malformed();
      const { range: span, message, severity = 1, source, code } = ts ? fromTypeScript(raw) : raw;
      if (severity !== 1 && severity !== 2 && severity !== 3 && severity !== 4) return malformed();
      if (!message) return malformed();
      // 根因：JDT LS 未把源文件纳入已导入工程时，仅推送 warning 16 "is a non-project file, only syntax errors are reported"，
      // 此前 diagnostics 仍返回 status: "ok"，误导调用方以为类型检查已通过。
      // 修复依据：命中非项目文件告警时强制标记 workspace_incomplete，使结果降级为 partial 并附带交叉核验提示。
      if (!ts && isJavaNonProjectDiagnostic(raw)) this.reasons.add("workspace_incomplete");
      const parsedRange = range(span);
      const msg = this.formatText(message, MAX_MESSAGE);
      const src = source !== undefined ? this.formatText(source, MAX_LABEL, true) : undefined;
      const cd =
        code !== undefined
          ? this.formatText(Number.isSafeInteger(code) ? String(code) : code, MAX_LABEL, true)
          : undefined;
      const item: Diagnostic = {
        range: parsedRange,
        severity,
        message: msg.text,
        ...(src !== undefined ? { source: src.text } : {}),
        ...(cd !== undefined ? { code: cd.text } : {}),
      };
      this.entries.push({
        item,
        redacted: msg.redacted || Boolean(src?.redacted) || Boolean(cd?.redacted),
        msgTruncated: msg.truncated || Boolean(src?.truncated) || Boolean(cd?.truncated),
      });
    }
  }

  /**
   * 根因：此前 `Report.add` 按语言服务原始返回顺序直接应用 `offset` 与 50 条截断，翻页期间服务端返回顺序变化会造成跨页重复与漏报。
   * 修复依据：先将全部规范化后的诊断按稳定全序排序，再执行 `offset`、`MAX_DIAGNOSTICS` 与字节上限切片。
   */
  finish(version: number): LspResult {
    const page = this.collect(MAX_DIAGNOSTICS);
    return {
      operation: "diagnostics",
      version,
      status: page.reasons?.length ? "partial" : page.diagnostics.length ? "ok" : "empty",
      ...page,
    };
  }

  // 工作区与单文档共用校验、排序和脱敏，按各自的协议预算只截取一次。
  collect(limit: number) {
    // 根因：codeActions 此前复用常规诊断首页（50 条上限），当目标错误排在第 51 条及以后时上下文丢失。
    // 修复依据：传入 matchPosition 时先按光标覆盖范围过滤再执行排序与 50 条切片，不扩大常规诊断单页输出。
    const scoped = this.matchPosition
      ? this.entries.filter((entry) =>
          diagnosticCoversPosition(entry.item.range, this.matchPosition!),
        )
      : this.entries;
    const sorted = [...scoped].sort((a, b) => compareDiagnostics(a.item, b.item));
    const start = Math.min(this.offset, sorted.length);
    const diagnostics: Diagnostic[] = [];
    for (let i = start; i < sorted.length; i++) {
      if (diagnostics.length === limit) {
        this.reasons.add("location_limit");
        break;
      }
      const entry = sorted[i]!;
      this.bytes += Buffer.byteLength(JSON.stringify(entry.item)) + 1;
      if (this.bytes > MAX_RESULT_BYTES) {
        this.reasons.add("output_limit");
        break;
      }
      if (entry.redacted) this.reasons.add("scope_filtered");
      if (entry.msgTruncated) this.reasons.add("output_limit");
      diagnostics.push(entry.item);
    }
    const { reasons } = this;
    const omitted = Math.max(0, sorted.length - (start + diagnostics.length));
    return {
      diagnostics,
      truncated: omitted > 0 || reasons.has("output_limit"),
      omitted,
      ...(reasons.size ? { reasons: [...reasons] } : {}),
    };
  }
}

export async function queryDiagnostics(
  connection: LanguageConnection,
  caps: Record<string, unknown>,
  uri: string,
  version: number,
  signal: AbortSignal,
  offset = 0,
  matchPosition?: { line: number; character: number },
): Promise<LspResult> {
  signal.throwIfAborted();
  const report = new Report(offset, matchPosition);
  const { diagnosticProvider: provider, executeCommandProvider: commands } = caps;
  if (isRecord(provider) || provider === true) {
    const identifier = isRecord(provider) ? provider.identifier : undefined;
    if (identifier !== undefined && typeof identifier !== "string") return malformed();
    const value = await connection.request(
      "textDocument/diagnostic",
      {
        textDocument: { uri },
        ...(identifier !== undefined ? { identifier } : {}),
      },
      signal,
    );
    if (!isRecord(value) || value.kind !== "full") return malformed();
    report.add(value.items);
  } else if (
    connection.bundledTypeScript &&
    isRecord(commands) &&
    Array.isArray(commands.commands) &&
    commands.commands.includes(TS_REQUEST)
  ) {
    // TS 5.3.0 的推送和 didClose 清空通知都无版本。串行请求固定的只读快照，不消费这些通知。
    const file = fileURLToPath(uri);
    for (const phase of TS_PHASES) {
      const value = await connection.request(
        "workspace/executeCommand",
        {
          command: TS_REQUEST,
          arguments: [phase, { file, includeLinePosition: true }, { expectsResult: true }],
        },
        signal,
      );
      if (!isRecord(value) || value.type !== "response" || value.command !== phase)
        return malformed();
      if (value.success !== true)
        throw new LspError("server_error", "TypeScript diagnostics failed.");
      report.add(value.body, true);
    }
  } else {
    report.add(await connection.waitForAnalysis(uri, version, signal));
  }
  signal.throwIfAborted();
  return report.finish(version);
}
