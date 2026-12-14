import { constants } from "node:fs";
import { access, open, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { LspQuery } from "@lcode/contracts";
import type { LspResult } from "@lcode/shared";

const MAX_SOURCE_BYTES = 4_000_000;
const MAX_SCAN_ITEMS = 2_048;
const MAX_LOCATIONS = 100;
const MAX_RESULT_BYTES = 64 * 1024;
const METADATA_RESERVE = 1024;
const MAX_HOVER_CHARS = 16_000;

export class LspError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "LspError";
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

export function resolveCursorPosition(
  text: string,
  { line, character }: LspQuery["position"],
  symbolName?: string,
): LspQuery["position"] {
  let current: string | undefined;
  if (Number.isSafeInteger(line) && line >= 0) {
    const newline = /\r\n|\r|\n/g;
    let index = 0;
    while (index < line && newline.exec(text)) index++;
    if (index === line) {
      const start = newline.lastIndex;
      current = text.slice(start, newline.exec(text)?.index);
    }
  }
  if (current === undefined) {
    throw new LspError(
      "invalid_position",
      "Read the file and place the cursor on a symbol using UTF-16 coordinates.",
    );
  }
  let targetCharacter = character;
  if (symbolName) {
    const exact: number[] = [];
    const checkLeft = /^[\p{ID_Continue}$]/u.test(symbolName);
    const checkRight = /[\p{ID_Continue}$]$/u.test(symbolName);
    for (
      let at = current.indexOf(symbolName);
      at !== -1;
      at = current.indexOf(symbolName, at + 1)
    ) {
      // 根因：旧实现存在 loose 子串回退且多处同名时不报错，导致行号偏移时 id 静默吸附到 void/width 并返回错误 ok。
      // 修复依据：仅接受完整 Unicode 标识符边界匹配；无精确匹配或存在多处歧义且无有效列提示时明确报 invalid_position。
      const beforeIsIdent =
        checkLeft && at > 0 && /[\p{ID_Continue}$]$/u.test(current.slice(0, at));
      const afterIsIdent =
        checkRight &&
        at + symbolName.length < current.length &&
        /^[\p{ID_Continue}$]/u.test(current.slice(at + symbolName.length));
      if (!beforeIsIdent && !afterIsIdent) exact.push(at);
    }
    if (!exact.length) {
      throw new LspError(
        "invalid_position",
        "Exact symbol not found on the given line. Read the file again.",
      );
    }
    if (exact.length === 1) {
      targetCharacter = exact[0]!;
    } else {
      const containing = exact.find((at) => character >= at && character <= at + symbolName.length);
      if (containing !== undefined) {
        targetCharacter = containing;
      } else if (character > 0) {
        const ranked = [...exact].sort((a, b) => Math.abs(a - character) - Math.abs(b - character));
        if (Math.abs(ranked[0]! - character) === Math.abs(ranked[1]! - character)) {
          throw new LspError(
            "invalid_position",
            "Ambiguous symbol_name on the given line; pass 1-based character to disambiguate.",
          );
        }
        targetCharacter = ranked[0]!;
      } else {
        throw new LspError(
          "invalid_position",
          "Multiple exact matches for symbol_name on this line; pass 1-based character to disambiguate.",
        );
      }
    }
  }
  if (
    !Number.isSafeInteger(targetCharacter) ||
    targetCharacter < 0 ||
    targetCharacter > current.length ||
    (/[\uD800-\uDBFF]/u.test(current.charAt(targetCharacter - 1)) &&
      /[\uDC00-\uDFFF]/u.test(current.charAt(targetCharacter)))
  ) {
    throw new LspError(
      "invalid_position",
      "Read the file and place the cursor on a symbol using UTF-16 coordinates.",
    );
  }
  return { line, character: targetCharacter };
}

export async function readSource(
  request: Pick<LspQuery, "workspaceRoot" | "filePath" | "position" | "symbolName">,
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
  if (!within(request.workspaceRoot, path)) throw denied;
  try {
    const [root, file] = await Promise.all([realpath(request.workspaceRoot), realpath(path)]);
    // 请求排队期间根目录链接可能被替换，读取正文前对照用户授权时记录的规范路径。
    if ((trustedRoot && relative(trustedRoot, root)) || !within(root, file)) throw denied;
    if (contextBudget && relative(path, file)) throw denied;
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
      const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, used));
      if (text.includes("\0"))
        throw new LspError("invalid_document", "LSP requires UTF-8 source text.");
      const resolvedPosition = resolveCursorPosition(text, request.position, request.symbolName);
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
  // JDT LS 在签名后附带目标机的工作区名和绝对源码链接，不能把这些信息带入会话；若剔除后正文清空须标 partial+scope_filtered。
  const rawLines = raw.split("\n");
  const keptLines = rawLines.filter((line) => !/\b(?:file|jdt|jar|vscode-remote):\//iu.test(line));
  const scopeFiltered = keptLines.length < rawLines.length;
  const text = keptLines.join("\n").trim();
  const base = { operation: "hover" as const, omitted: 0 };
  if (!text && !scanLimit) {
    return scopeFiltered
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
  const hover = {
    text: rendered,
    ...(value?.range !== undefined ? { range: range(value.range) } : {}),
  };
  return {
    ...base,
    status: truncated ? "partial" : "ok",
    hover: text ? hover : null,
    truncated,
    ...(truncated ? { reasons } : {}),
  };
}

async function locationPath(root: string, uri: string) {
  try {
    const url = new URL(uri);
    if (url.protocol !== "file:" || url.host || url.search || url.hash) return;
    const file = fileURLToPath(url);
    if (!within(root, file)) return;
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
): Promise<LspResult> {
  signal.throwIfAborted();
  if (operation === "hover") return hoverResult(value);
  const results = new LocationResults(root, signal);
  await results.navigation(value, operation === "findReferences");
  return results.finish(operation);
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

  async resolve(uri: unknown, rawRange: unknown) {
    this.signal.throwIfAborted();
    if (typeof uri !== "string") return malformed();
    const span = range(rawRange);
    if (!this.paths.has(uri)) {
      this.paths.set(uri, await locationPath(this.root, uri));
      this.signal.throwIfAborted();
    }
    const file_path = this.paths.get(uri);
    if (!file_path) {
      this.reasons.add("scope_filtered");
      return;
    }
    return { file_path, range: span };
  }

  add(location: Location) {
    const { file_path, range, relation } = location;
    // 层级与影响范围按符号起点合并；后查的实现取代普通引用。原导航仍按完整区间去重。
    const key = JSON.stringify([file_path, relation ? range.start : range]);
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

  finish(operation: LspQuery["operation"]): LspResult {
    this.signal.throwIfAborted();
    const { unique, reasons } = this;
    const ordered = [...unique.values()].sort(
      (a, b) =>
        a.file_path.localeCompare(b.file_path) ||
        a.range.start.line - b.range.start.line ||
        a.range.start.character - b.range.start.character ||
        a.range.end.line - b.range.end.line ||
        a.range.end.character - b.range.end.character,
    );
    const locations: typeof ordered = [];
    let bytes = METADATA_RESERVE;
    for (const location of ordered) {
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
    const omitted = ordered.length - locations.length;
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
