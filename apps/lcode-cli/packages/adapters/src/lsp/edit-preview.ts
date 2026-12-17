import { createHash } from "node:crypto";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { LspQuery } from "@lcode/contracts";
import { redactLspDiagnosticText, type LspResult } from "@lcode/shared";
import type { LanguageConnection } from "./connection.js";
import { queryDiagnostics } from "./diagnostics.js";
import { isRecord, malformed, readSource } from "./documents.js";
import {
  applyTextEdits,
  buildUniquePatchHunk,
  normalizeWorkspaceEditChanges,
  unsupportedEditPreview,
} from "./edit-preview-patch.js";
import { assertSafeRename, type RenamedFileSnapshot } from "./rename-safety.js";
import { probeVolumeCaseSensitive } from "./uri-key.js";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export async function textPreview(
  edit: unknown,
  request: LspQuery,
  signal: AbortSignal,
  title: string,
  anchor?: string,
  version?: number,
  typescriptPath?: string,
) {
  const changes = normalizeWorkspaceEditChanges(edit, anchor, version);
  const files: NonNullable<LspResult["preview"]>["files"] = [];
  const snapshots: RenamedFileSnapshot[] = [];
  const patch = ["*** Begin Patch"];
  const budget = { remainingBytes: 8 * 1024 * 1024 };
  let count = 0;
  // 提前探测工作区所在卷真实大小写敏感性，供后续重命名检查在大小写敏感/不敏感 APFS 卷上准确区分路径。
  await probeVolumeCaseSensitive(request.workspaceRoot);
  // 按与系统 locale 无关的 UTF-16 码元全序遍历，确保补丁文件顺序与 SHA-256 digest 跨 OS/locale 一致。
  for (const [uri, list] of [...changes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    count += list.length;
    if (count > 200) {
      return unsupportedEditPreview(`Edit preview exceeds the 200-edit limit (${count} edits).`);
    }
    if (!uri.startsWith("file:")) return unsupportedEditPreview();
    const filePath = fileURLToPath(uri);
    const source = await readSource(
      { workspaceRoot: request.workspaceRoot, filePath, position: { line: 0, character: 0 } },
      signal,
      request.workspaceRoot,
      budget,
    );
    const canonicalFilePath = fileURLToPath(source.uri);
    const file_path = relative(source.root, canonicalFilePath).replaceAll("\\", "/");
    if (
      !file_path ||
      file_path.trim() !== file_path ||
      /[\r\n]/u.test(file_path) ||
      files.some((f) => f.file_path === file_path)
    ) {
      return unsupportedEditPreview();
    }
    const { before, after, spans } = applyTextEdits(source.text, list);
    if (before === after) continue;
    snapshots.push({ filePath: canonicalFilePath, before, after, spans });
    files.push({ file_path, before: hash(before), after: hash(after) });
    patch.push("*** Update File: " + file_path, ...buildUniquePatchHunk(before, after));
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
  if (body.length > 16000 || Buffer.byteLength(JSON.stringify({ body, files })) > 14500) {
    return unsupportedEditPreview("Edit preview exceeds the 16 KB patch output limit.");
  }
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
    if (!caps.renameProvider || !query || !/^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u.test(query)) {
      return unsupportedEditPreview();
    }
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
  if (!caps.codeActionProvider) return unsupportedEditPreview();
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
  if (!selected || selected.blocked || report.status === "partial") return unsupportedEditPreview();
  const action = selected.action.edit
    ? selected.action
    : await connection.request("codeAction/resolve", selected.action, signal);
  if (!isRecord(action) || action.command || action.disabled || !action.edit) {
    return unsupportedEditPreview();
  }
  if (!text.length) return empty();
  return finish(await textPreview(action.edit, request, signal, selected.title, uri, version));
}
