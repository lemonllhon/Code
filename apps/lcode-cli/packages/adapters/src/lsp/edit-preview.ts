import { createHash } from "node:crypto";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { LspQuery } from "@lcode/contracts";
import { redactLspDiagnosticText, type LspResult } from "@lcode/shared";
import type { LanguageConnection } from "./connection.js";
import { isRecord, malformed, LspError, readSource } from "./documents.js";
import { queryDiagnostics } from "./diagnostics.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function unsupported(): never {
  throw new LspError("unsupported_operation", "A complete text-only edit is required.");
}
// rust-analyzer 在 Windows 回传小写盘符。只统一盘符，路径其余部分仍精确匹配，防止混淆区分大小写的目录。
function anchorUri(uri: string, anchor?: string) {
  if (process.platform !== "win32" || !anchor || !/^file:\/\/\/[a-z]:\//i.test(uri)) return uri;
  const normalizeDrive = (value: string) =>
    value.replace(/^file:\/\/\/[A-Z]:\//, (drive) => drive.toLowerCase());
  return normalizeDrive(uri) === normalizeDrive(anchor) ? anchor : uri;
}

function changeSet(edit: unknown, anchor?: string, version?: number) {
  if (!isRecord(edit) || edit.changeAnnotations) return unsupported();
  const changes = new Map<string, unknown[]>();
  if (Array.isArray(edit.documentChanges) && edit.changes === undefined) {
    for (const item of edit.documentChanges) {
      if (
        !isRecord(item) ||
        item.kind ||
        !isRecord(item.textDocument) ||
        typeof item.textDocument.uri !== "string" ||
        !Array.isArray(item.edits)
      )
        return unsupported();
      const uri = anchorUri(item.textDocument.uri, anchor);
      if (
        changes.has(uri) ||
        (item.textDocument.version != null &&
          (uri !== anchor || item.textDocument.version !== version))
      )
        return unsupported();
      changes.set(uri, item.edits);
    }
  } else if (isRecord(edit.changes) && edit.documentChanges === undefined) {
    for (const [uri, list] of Object.entries(edit.changes)) {
      if (!Array.isArray(list)) return malformed();
      const target = anchorUri(uri, anchor);
      if (changes.has(target)) return unsupported();
      changes.set(target, list);
    }
  } else return unsupported();
  if (changes.size > 20) return unsupported();
  return changes;
}
function transform(text: string, edits: unknown[]) {
  const lines = text.split(/\r\n|\n/);
  const starts = [0];
  for (const match of text.matchAll(/\n/g)) starts.push(match.index + 1);
  function offset(pos: unknown) {
    if (!isRecord(pos)) return malformed();
    const { line, character } = pos;
    if (
      typeof line !== "number" ||
      typeof character !== "number" ||
      !Number.isSafeInteger(line) ||
      !Number.isSafeInteger(character) ||
      line < 0 ||
      character < 0 ||
      character > (lines[line]?.length ?? -1)
    )
      return malformed();
    const index = starts[line]! + character;
    if (/[\uDC00-\uDFFF]/u.test(text.charAt(index))) return malformed();
    return index;
  }
  const ranges = edits
    .map((edit) => {
      if (
        !isRecord(edit) ||
        edit.annotationId !== undefined ||
        typeof edit.newText !== "string" ||
        edit.newText.includes("\0") ||
        !isRecord(edit.range)
      )
        return unsupported();
      return {
        start: offset(edit.range.start),
        end: offset(edit.range.end),
        replacement: edit.newText,
      };
    })
    .sort((a, b) => b.start - a.start);
  let limit = text.length,
    previous = -1;
  const parts: string[] = [];
  for (const { start, end, replacement } of ranges) {
    if (start > end || end > limit || start === previous) return unsupported();
    parts.push(text.slice(end, limit), replacement);
    previous = limit = start;
  }
  parts.push(text.slice(0, limit));
  return parts.reverse().join("").replaceAll("\r\n", "\n");
}
function hunk(before: string, after: string) {
  const from = before.split("\n"),
    to = after.split("\n");
  if (before.endsWith("\n")) from.pop();
  if (after.endsWith("\n")) to.pop();
  let start = 0;
  while (start < Math.min(from.length, to.length) && from[start] === to[start]) start++;
  start = Math.max(0, start - 1);
  let end = 0;
  while (Math.min(from.length, to.length) - start > end && from.at(-1 - end) === to.at(-1 - end))
    end++;
  end = Math.max(0, end - 1);
  return [
    "@@",
    ...from.slice(start, from.length - end).map((line) => "-" + line),
    ...to.slice(start, to.length - end).map((line) => "+" + line),
  ];
}
export async function textPreview(
  edit: unknown,
  request: LspQuery,
  signal: AbortSignal,
  title: string,
  anchor?: string,
  version?: number,
) {
  const changes = changeSet(edit, anchor, version);
  const files: NonNullable<LspResult["preview"]>["files"] = [];
  const patch = ["*** Begin Patch"];
  const budget = { remainingBytes: 8 * 1024 * 1024 };
  let count = 0;
  for (const [uri, list] of [...changes].sort(([a], [b]) => a.localeCompare(b))) {
    count += list.length;
    if (count > 200 || !uri.startsWith("file:")) return unsupported();
    const filePath = fileURLToPath(uri);
    const file_path = relative(request.workspaceRoot, filePath).replaceAll("\\", "/");
    if (
      !file_path ||
      file_path.trim() !== file_path ||
      /[\r\n]/u.test(file_path) ||
      files.some((f) => f.file_path === file_path)
    )
      return unsupported();
    const source = await readSource(
      { workspaceRoot: request.workspaceRoot, filePath, position: { line: 0, character: 0 } },
      signal,
      request.workspaceRoot,
      budget,
    );
    const before = source.text.replaceAll("\r\n", "\n");
    const after = transform(source.text, list);
    if (before === after) continue;
    files.push({ file_path, before: hash(before), after: hash(after) });
    patch.push("*** Update File: " + file_path, ...hunk(before, after));
  }
  if (!files.length) return { files, text: "" };
  patch.push("*** End Patch");
  const body = patch.join("\n");
  if (body.length > 16000 || Buffer.byteLength(JSON.stringify({ body, files })) > 14500)
    return unsupported();
  const digest = hash(
    JSON.stringify([
      request.workspaceIdentity ?? request.workspaceRoot,
      request.remoteSessionId,
      anchor,
      request.operation,
      request.position,
      request.query,
      files,
      body,
    ]),
  );
  return { files, text: title, patch: body, digest };
}

export async function queryEditPreview(
  connection: LanguageConnection,
  caps: Record<string, unknown>,
  request: LspQuery,
  uri: string,
  version: number,
  text: string,
  signal: AbortSignal,
): Promise<LspResult> {
  const { operation, position, query } = request;
  const textDocument = { uri };
  const finish = (preview: NonNullable<LspResult["preview"]>): LspResult => ({
    operation,
    preview,
    status: preview.text ? "ok" : "empty",
    omitted: 0,
    truncated: false,
  });
  const empty = () => finish({ files: [], text: "" });
  if (operation === "previewRename") {
    if (!caps.renameProvider || !query || !/^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(query))
      return unsupported();
    if (isRecord(caps.renameProvider) && caps.renameProvider.prepareProvider) {
      const prepared = await connection.request(
        "textDocument/prepareRename",
        { textDocument, position },
        signal,
      );
      if (!prepared) return empty();
      if (!isRecord(prepared) || (!prepared.range && !prepared.start && !prepared.defaultBehavior))
        return malformed();
    }
    const edit = await connection.request(
      "textDocument/rename",
      { textDocument, position, newName: query },
      signal,
    );
    return edit === null
      ? empty()
      : finish(await textPreview(edit, request, signal, "Rename → " + query, uri, version));
  }
  if (!caps.codeActionProvider) return unsupported();
  const report = await queryDiagnostics(connection, caps, uri, version, signal);
  const point = ({ line, character }: typeof position) => ({
    line: line - 1,
    character: character - 1,
  });
  const diagnostics = (report.diagnostics ?? [])
    .map((d) => ({
      ...d,
      code: d.code && /^\d+$/u.test(d.code) ? Number(d.code) : d.code,
      range: { start: point(d.range.start), end: point(d.range.end) },
    }))
    .filter(
      ({ range: { start, end } }) =>
        (position.line > start.line ||
          (position.line === start.line && position.character >= start.character)) &&
        (position.line < end.line ||
          (position.line === end.line && position.character <= end.character)),
    );
  const range = diagnostics[0]?.range ?? { start: position, end: position };
  const value = await connection.request(
    "textDocument/codeAction",
    { textDocument, range, context: { diagnostics, only: ["quickfix"] } },
    signal,
  );
  if (value === null) return empty();
  if (!Array.isArray(value)) return malformed();
  const actions = value.slice(0, 5).map((action: unknown) => {
    if (!isRecord(action) || typeof action.title !== "string") return malformed();
    const blocked = action.disabled
      ? "disabled"
      : action.command
        ? "command"
        : !action.edit &&
            !(isRecord(caps.codeActionProvider) && caps.codeActionProvider.resolveProvider)
          ? "no edit"
          : "";
    const title = redactLspDiagnosticText(action.title).text.slice(0, 400);
    // 同一个拼写错误可能得到新建方法或压制告警的建议。保留服务序号，不按标题自动执行。
    const category = /ignore|suppress|noqa|disable|忽略|禁用/i.test(title)
      ? "suppression"
      : /^(create|declare|generate)\b|^(创建|生成|声明)/i.test(title)
        ? "creation"
        : /change spelling|change to |更改为/i.test(title)
          ? "correction"
          : "";
    return {
      action,
      blocked,
      title:
        (action.isPreferred ? "* " : "") +
        title +
        (category ? " [" + category + "]" : "") +
        (blocked ? " [" + blocked + "]" : ""),
    };
  });
  if (!query) {
    const result = finish({
      files: [],
      text: actions.map((item, i) => String(i + 1) + ". " + item.title).join("\n"),
    });
    if (value.length > 5) {
      result.status = "partial";
      result.truncated = true;
      result.omitted = value.length - 5;
      result.reasons = ["output_limit"];
    }
    return result;
  }
  const selected = actions[Number(query) - 1];
  if (!selected || selected.blocked || report.status === "partial") return unsupported();
  const action = selected.action.edit
    ? selected.action
    : await connection.request("codeAction/resolve", selected.action, signal);
  if (!isRecord(action) || action.command || action.disabled || !action.edit) return unsupported();
  if (!text.length) return empty();
  return finish(await textPreview(action.edit, request, signal, selected.title, uri, version));
}
