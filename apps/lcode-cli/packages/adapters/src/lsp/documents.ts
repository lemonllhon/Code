import { constants } from "node:fs";
import { access, lstat, open, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { LspQuery } from "@lcode/contracts";
import { redactLspDiagnosticText, type LspResult } from "@lcode/shared";
import { LspError, resolveCursorPosition } from "./cursor-position.js";
import { normalizeDarwinAliasPath, probeVolumeCaseSensitive } from "./uri-key.js";

export { LspError, resolveCursorPosition };

const MAX_SOURCE_BYTES = 4_000_000;
const MAX_SCAN_ITEMS = 2_048;
const MAX_LOCATIONS = 100;
const MAX_RESULT_BYTES = 64 * 1024;
const METADATA_RESERVE = 1024;
const MAX_HOVER_CHARS = 16_000;
const HOVER_SOURCE_FOOTNOTE = /\bSource:[ \t]*\*?\[[^[\]\r\n]*\]\(\[path redacted\]\)\*?/giu;
const HOVER_SOURCE_ONLY =
  /^(?:Source:\s*)?(?:(?:\*?\[[^\]]*\]\(\[path redacted\]\)\*?|["'`<]?\[path redacted\]["'`>]?)(?:[\s,;]+|$))+$/iu;
const HOVER_MARKUP_ONLY = /^(?:(?:`{3,}|~{3,})[^`~]*|---)$/u;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function compareCodeUnits(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

export async function readSource(
  request: Pick<
    LspQuery,
    "workspaceRoot" | "filePath" | "position" | "symbolName" | "explicitCharacter"
  >,
  signal: AbortSignal,
  trustedRoot?: string,
  contextBudget?: { remainingBytes: number },
) {
  signal.throwIfAborted();
  const path = resolve(request.workspaceRoot, request.filePath);
  const denied = new LspError(
    "permission_denied",
    "LSP needs a readable source inside the selected workspace.",
  );
  // 相对路径不得先跳出 workspaceRoot 再绕回；绝对路径允许 macOS `/var`↔`/private/var` 或 APFS 大小写变体进入后续 realpath 核验。
  if (!isAbsolute(request.filePath) && !within(request.workspaceRoot, path)) throw denied;
  try {
    const [root, file] = await Promise.all([realpath(request.workspaceRoot), realpath(path)]);
    // 请求排队期间根目录链接可能被替换，读取正文前对照用户授权时记录的规范路径。
    if ((trustedRoot && relative(trustedRoot, root)) || !within(root, file)) throw denied;
    if (contextBudget) {
      const linkInfo = await lstat(path);
      if (linkInfo.isSymbolicLink()) throw denied;
      const normPath = normalizeDarwinAliasPath(path);
      const normFile = normalizeDarwinAliasPath(file);
      if (relative(normPath, normFile)) {
        const sensitive = await probeVolumeCaseSensitive(file);
        if (sensitive || relative(normPath.toLowerCase(), normFile.toLowerCase())) throw denied;
      }
    }
    // 先拒绝管道和设备，再对打开的文件重新核验类型与大小，避免读取发生在检查之前。
    if (!(await stat(file)).isFile()) throw denied;
    const handle = await open(file, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw denied;
      if (
        info.size > MAX_SOURCE_BYTES ||
        (contextBudget && info.size > contextBudget.remainingBytes)
      )
        throw new LspError("document_too_large", "Source exceeds the LSP document limit.");
      if (contextBudget) contextBudget.remainingBytes -= info.size;
      const buffer = Buffer.allocUnsafe(info.size + 1);
      let used = 0;
      while (used < buffer.length) {
        signal.throwIfAborted();
        const { bytesRead } = await handle.read(buffer, used, buffer.length - used);
        if (!bytesRead) break;
        used += bytesRead;
      }
      if (used !== info.size)
        throw new LspError("source_changed", "The source changed. Read it again.");
      // UTF-8 解码器已剥离一个 BOM；再次剥离会误删正文起始的 U+FEFF，导致预览摘要不匹配。
      const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, used));
      if (text.includes("\0"))
        throw new LspError("invalid_document", "LSP requires UTF-8 source text.");
      const resolvedPosition = resolveCursorPosition(
        text,
        request.position,
        request.symbolName,
        request.explicitCharacter,
      );
      return { root, uri: pathToFileURL(file).href, text, position: resolvedPosition };
    } finally {
      await handle.close();
    }
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof LspError) throw error;
    if (error instanceof TypeError)
      throw new LspError("invalid_document", "LSP requires UTF-8 source text.");
    throw denied;
  }
}

export function malformed(): never {
  throw new LspError("malformed_response", "Invalid response from the language server.");
}

function position(value: unknown) {
  if (!isRecord(value)) return malformed();
  const { line, character } = value;
  if (
    typeof line !== "number" ||
    typeof character !== "number" ||
    !Number.isSafeInteger(line) ||
    !Number.isSafeInteger(character) ||
    line < 0 ||
    character < 0 ||
    line > 0x7fffffff ||
    character > 0x7fffffff
  )
    return malformed();
  return { line: line + 1, character: character + 1 };
}

export function range(value: unknown) {
  if (!isRecord(value)) return malformed();
  const start = position(value.start),
    end = position(value.end);
  if (start.line > end.line || (start.line === end.line && start.character > end.character))
    return malformed();
  return { start, end };
}

function hoverText(value: unknown): string {
  if (typeof value === "string") return value;
  if (
    isRecord(value) &&
    typeof value.value === "string" &&
    (value.kind === "plaintext" || value.kind === "markdown" || typeof value.language === "string")
  )
    return value.value;
  return malformed();
}

function hoverResult(value: unknown): LspResult {
  if (value !== null && !isRecord(value)) return malformed();
  const contents = value?.contents;
  const scanLimit = Array.isArray(contents) && contents.length > MAX_SCAN_ITEMS;
  const raw = value
    ? (Array.isArray(contents)
        ? contents.slice(0, MAX_SCAN_ITEMS).map(hoverText).join("\n\n")
        : hoverText(contents)
      ).trim()
    : "";
  // 按 URI 整行删除会吞掉同行的弃用建议和字面量声明。单斜杠的私有协议先按 file:/ 处理，
  // 让共享扫描器统一决定 URI 与普通绝对路径的边界，避免漏出协议或路径片段。
  const { text: sanitized, redacted } = redactLspDiagnosticText(
    raw.replace(/\b(?:jdt|jar|vscode-remote):\/(?!\/)/giu, "file:/"),
  );
  // JDT 来源脚注会夹带工作区名，同行有签名时也只剔除脚注。空围栏和分隔线不算正文。
  const lines = (redacted ? sanitized.replace(HOVER_SOURCE_FOOTNOTE, "") : sanitized)
    .split("\n")
    .filter((line) => !redacted || !HOVER_SOURCE_ONLY.test(line.trim()));
  const text = lines.some((line) => line.trim() && !HOVER_MARKUP_ONLY.test(line.trim()))
    ? lines.join("\n").trim()
    : "";
  const base = { operation: "hover" as const, omitted: 0 };
  if (!text && !scanLimit) {
    return redacted
      ? { ...base, status: "partial", hover: null, truncated: false, reasons: ["scope_filtered"] }
      : { ...base, status: "empty", hover: null, truncated: false };
  }
  let rendered = text.slice(0, MAX_HOVER_CHARS);
  while (Buffer.byteLength(JSON.stringify(rendered)) > MAX_RESULT_BYTES - METADATA_RESERVE)
    rendered = rendered.slice(0, Math.floor(rendered.length * 0.8));
  const reasons: NonNullable<LspResult["reasons"]> = [];
  if (scanLimit) reasons.push("request_limit");
  if (rendered.length < text.length) {
    reasons.push("output_limit");
    rendered = rendered.replace(/[\uD800-\uDBFF]$/u, "");
  }
  const truncated = reasons.length > 0;
  if (redacted) reasons.push("scope_filtered");
  const hover = {
    text: rendered,
    ...(value?.range !== undefined ? { range: range(value.range) } : {}),
  };
  return {
    ...base,
    status: reasons.length ? "partial" : "ok",
    hover: text ? hover : null,
    truncated,
    ...(reasons.length ? { reasons } : {}),
  };
}

async function locationPath(root: string, uri: string) {
  try {
    const url = new URL(uri);
    if (url.protocol !== "file:" || url.host || url.search || url.hash) return;
    const file = fileURLToPath(url);
    // 先经 realpath 归并 macOS `/var`↔`/private/var` 与 APFS 大小写变体，再对规范路径做越界校验。
    const actual = await realpath(file);
    if (!within(root, actual) || !(await stat(actual)).isFile()) return;
    await access(actual, constants.R_OK);
    return relative(root, actual).split(sep).join("/");
  } catch {
    return;
  }
}

export async function translateResult(
  operation: LspQuery["operation"],
  value: unknown,
  root: string,
  signal: AbortSignal,
  offset = 0,
): Promise<LspResult> {
  signal.throwIfAborted();
  if (operation === "hover") return hoverResult(value);
  const results = new LocationResults(root, signal);
  await results.navigation(value, operation === "findReferences");
  return results.finish(operation, offset);
}

type Location = NonNullable<LspResult["locations"]>[number];

/** 单次查询的所有响应共用预算；只限制最终位置数仍会无界处理重复项和根外项。 */
export class LocationResults {
  readonly reasons = new Set<NonNullable<LspResult["reasons"]>[number]>();
  private readonly paths = new Map<string, string | undefined>();
  private readonly unique = new Map<string, Location>();
  private remaining = MAX_SCAN_ITEMS;

  constructor(
    private readonly root: string,
    private readonly signal: AbortSignal,
  ) {}

  canRequest() {
    this.signal.throwIfAborted();
    if (this.remaining > 0) return true;
    this.reasons.add("request_limit");
    return false;
  }

  scan(items: unknown[]) {
    this.signal.throwIfAborted();
    if (items.length > this.remaining) this.reasons.add("request_limit");
    const batch = items.slice(0, this.remaining);
    this.remaining -= batch.length;
    return batch;
  }

  async resolveFile(uri: unknown) {
    this.signal.throwIfAborted();
    if (typeof uri !== "string") return malformed();
    if (!this.paths.has(uri)) {
      this.paths.set(uri, await locationPath(this.root, uri));
      this.signal.throwIfAborted();
    }
    const file_path = this.paths.get(uri);
    if (!file_path) {
      this.reasons.add("scope_filtered");
      return;
    }
    return { file_path };
  }

  async resolve(uri: unknown, rawRange: unknown) {
    this.signal.throwIfAborted();
    if (typeof uri !== "string") return malformed();
    const span = range(rawRange);
    const file = await this.resolveFile(uri);
    return file ? { ...file, range: span } : undefined;
  }

  add(location: Location) {
    const { file_path, range: span, relation, name, kind } = location;
    // 根因：workspaceSymbol 无坐标项此前伪造 1:1 区间并仅按 [file_path, range] 去重，导致同文件多个符号被静默折叠为一条。
    // 修复依据：无 range 时按 (file_path, name, kind) 去重；有 range 时保持既有按起点（层级/影响）或完整区间去重语义。
    const key = span
      ? JSON.stringify([file_path, relation ? span.start : span])
      : JSON.stringify([file_path, "no-range", name ?? "", kind ?? ""]);
    this.unique.set(key, location);
  }

  async navigation(
    value: unknown,
    references: boolean,
    relation?: "reference" | "implementation",
    exclude?: (item: unknown) => boolean,
  ) {
    if (references && value !== null && !Array.isArray(value)) return malformed();
    const raw = value === null ? [] : Array.isArray(value) ? value : [value];
    for (const item of this.scan(raw)) {
      if (!isRecord(item)) return malformed();
      if (exclude?.(item)) continue;
      const link = "targetUri" in item;
      if (link && (references || !Array.isArray(value))) return malformed();
      const location = link
        ? await this.resolve(item.targetUri, item.targetSelectionRange)
        : await this.resolve(item.uri, item.range);
      if (location) this.add(relation ? { ...location, relation } : location);
    }
  }

  finish(operation: LspQuery["operation"], offset = 0): LspResult {
    this.signal.throwIfAborted();
    const { unique, reasons } = this;
    const ordered = [...unique.values()].sort(
      (a, b) =>
        compareCodeUnits(a.file_path, b.file_path) ||
        (a.range?.start.line ?? 0) - (b.range?.start.line ?? 0) ||
        (a.range?.start.character ?? 0) - (b.range?.start.character ?? 0) ||
        (a.range?.end.line ?? 0) - (b.range?.end.line ?? 0) ||
        (a.range?.end.character ?? 0) - (b.range?.end.character ?? 0) ||
        compareCodeUnits(a.name ?? "", b.name ?? "") ||
        compareCodeUnits(a.kind ?? "", b.kind ?? ""),
    );
    const start = offset > 0 ? Math.min(offset, ordered.length) : 0;
    const locations: typeof ordered = [];
    let bytes = METADATA_RESERVE;
    for (let i = start; i < ordered.length; i++) {
      const location = ordered[i]!;
      if (locations.length >= MAX_LOCATIONS) {
        reasons.add("location_limit");
        break;
      }
      bytes += Buffer.byteLength(JSON.stringify(location)) + 1;
      if (bytes > MAX_RESULT_BYTES) {
        reasons.add("output_limit");
        break;
      }
      locations.push(location);
    }
    const omitted = Math.max(0, ordered.length - (start + locations.length));
    return {
      operation,
      status: reasons.size ? "partial" : locations.length ? "ok" : "empty",
      locations,
      truncated: omitted > 0 || reasons.has("request_limit"),
      omitted,
      ...(reasons.size ? { reasons: [...reasons] } : {}),
    };
  }
}
