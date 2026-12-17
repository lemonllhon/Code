import { createHash } from "node:crypto";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { LspQuery } from "@lcode/contracts";
import { redactLspDiagnosticText, type LspResult } from "@lcode/shared";
import type { LanguageConnection } from "./connection.js";
import { isRecord, malformed, LspError, readSource } from "./documents.js";
import { queryDiagnostics } from "./diagnostics.js";
import { assertSafeRename, type RenamedFileSnapshot, type RenamedSpan } from "./rename-safety.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function unsupported(message = "A complete text-only edit is required."): never {
  throw new LspError("unsupported_operation", message);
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
  if (changes.size > 20)
    return unsupported(`Edit preview exceeds the 20-file limit (${changes.size} files).`);
  return changes;
}
function transform(text: string, edits: unknown[]) {
  const lines = text.split(/\r\n|\n/);
  const rawStarts = [0];
  for (const match of text.matchAll(/\n/g)) rawStarts.push(match.index + 1);
  const before = lines.join("\n");
  const lfStarts = [0];
  for (let i = 0; i < lines.length - 1; i++) lfStarts.push(lfStarts[i]! + lines[i]!.length + 1);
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
    const rawIndex = rawStarts[line]! + character;
    if (/[\uDC00-\uDFFF]/u.test(text.charAt(rawIndex))) return malformed();
    return lfStarts[line]! + character;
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
        beforeStart: offset(edit.range.start),
        beforeEnd: offset(edit.range.end),
        replacement: edit.newText.replaceAll("\r\n", "\n"),
      };
    })
    .sort((a, b) => a.beforeStart - b.beforeStart || a.beforeEnd - b.beforeEnd);
  let cursor = 0;
  let afterLen = 0;
  let prevBeforeStart = -1;
  const parts: string[] = [];
  const spans: RenamedSpan[] = [];
  for (const { beforeStart, beforeEnd, replacement } of ranges) {
    if (
      beforeStart > beforeEnd ||
      beforeEnd > before.length ||
      beforeStart < cursor ||
      beforeStart === prevBeforeStart
    )
      return unsupported();
    const unchanged = before.slice(cursor, beforeStart);
    parts.push(unchanged, replacement);
    afterLen += unchanged.length;
    const afterStart = afterLen;
    afterLen += replacement.length;
    spans.push({ beforeStart, beforeEnd, afterStart, afterEnd: afterLen });
    prevBeforeStart = beforeStart;
    cursor = beforeEnd;
  }
  parts.push(before.slice(cursor));
  return { before, after: parts.join(""), spans };
}

function findFirstSequence(
  lines: readonly string[],
  pattern: readonly string[],
  startIndex: number,
): number {
  const maxStart = lines.length - pattern.length;
  for (let idx = startIndex; idx <= maxStart; idx++) {
    let matched = true;
    for (let offset = 0; offset < pattern.length; offset++) {
      if (lines[idx + offset] !== pattern[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) return idx;
  }
  return -1;
}

function hunk(before: string, after: string) {
  const from = before.split("\n"),
    to = after.split("\n");
  if (before.endsWith("\n")) from.pop();
  if (after.endsWith("\n")) to.pop();
  let diffStart = 0;
  while (diffStart < Math.min(from.length, to.length) && from[diffStart] === to[diffStart])
    diffStart++;
  const baseStart = Math.max(0, diffStart - 1);
  let end = 0;
  while (
    Math.min(from.length, to.length) - baseStart > end &&
    from.at(-1 - end) === to.at(-1 - end)
  )
    end++;
  end = Math.max(0, end - 1);

  // 根因：仅保留 1 行前置上下文时，若同文件前部存在相同局部代码块，ApplyPatch 解析器会优先命中前一个重复块并触发摘要不匹配。
  // 修复依据：当前置切片并非全文件首处匹配时，优先向上选取唯一非空锚点行作为 `@@ <header>`，无唯一锚点时向前扩展只读上下文行直至唯一定位。
  const oldCore = from.slice(baseStart, from.length - end);
  let header = "@@";
  let contextStart = baseStart;
  if (oldCore.length > 0 && findFirstSequence(from, oldCore, 0) !== baseStart) {
    let anchored = false;
    for (let h = baseStart - 1; h >= 0; h--) {
      const candidate = from[h]!.trimEnd();
      if (!candidate.trim()) continue;
      const exactHit = from.indexOf(candidate);
      if (exactHit !== -1 && exactHit !== h) continue;
      if (from.findIndex((line) => line.trimEnd() === candidate) !== h) continue;
      if (findFirstSequence(from, oldCore, h + 1) === baseStart) {
        header = "@@ " + candidate;
        anchored = true;
        break;
      }
    }
    if (!anchored) {
      while (
        contextStart > 0 &&
        findFirstSequence(from, from.slice(contextStart, from.length - end), 0) !== contextStart
      ) {
        contextStart--;
      }
    }
  }
  return [
    header,
    ...from.slice(contextStart, baseStart).map((line) => " " + line),
    ...oldCore.map((line) => "-" + line),
    ...to.slice(baseStart, to.length - end).map((line) => "+" + line),
  ];
}

export async function textPreview(
  edit: unknown,
  request: LspQuery,
  signal: AbortSignal,
  title: string,
  anchor?: string,
  version?: number,
  typescriptPath?: string,
) {
  const changes = changeSet(edit, anchor, version);
  const files: NonNullable<LspResult["preview"]>["files"] = [];
  const snapshots: RenamedFileSnapshot[] = [];
  const patch = ["*** Begin Patch"];
  const budget = { remainingBytes: 8 * 1024 * 1024 };
  let count = 0;
  for (const [uri, list] of [...changes].sort(([a], [b]) => a.localeCompare(b))) {
    count += list.length;
    if (count > 200)
      return unsupported(`Edit preview exceeds the 200-edit limit (${count} edits).`);
    if (!uri.startsWith("file:")) return unsupported();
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
    const { before, after, spans } = transform(source.text, list);
    if (before === after) continue;
    snapshots.push({ filePath, before, after, spans });
    files.push({ file_path, before: hash(before), after: hash(after) });
    patch.push("*** Update File: " + file_path, ...hunk(before, after));
  }
  if (!files.length) return { files, text: "" };
  if (request.operation === "previewRename" && request.query) {
    assertSafeRename({
      workspaceRoot: request.workspaceRoot,
      anchorFilePath: request.filePath,
      newName: request.query,
      files: snapshots,
      typescriptPath,
    });
  }
  patch.push("*** End Patch");
  const body = patch.join("\n");
  if (body.length > 16000 || Buffer.byteLength(JSON.stringify({ body, files })) > 14500)
    return unsupported("Edit preview exceeds the 16 KB patch output limit.");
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
  typescriptPath?: string,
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
      : finish(
          await textPreview(
            edit,
            request,
            signal,
            "Rename → " + query,
            uri,
            version,
            typescriptPath,
          ),
        );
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
