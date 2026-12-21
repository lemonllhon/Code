import { createHash } from "node:crypto";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { LspQuery } from "@lcode/contracts";
import { redactLspDiagnosticText, type LspResult } from "@lcode/shared";
import type { LanguageConnection } from "./connection.js";
import { normalizeDocumentUriKey } from "./connection-status.js";
import { queryDiagnostics } from "./diagnostics.js";
import { isRecord, malformed, readSource } from "./documents.js";
import {
  applyTextEdits,
  buildUniquePatchHunk,
  normalizeWorkspaceEditChanges,
  unsupportedEditPreview,
} from "./edit-preview-patch.js";
import { analyzePython } from "./rename-python.js";
import {
  discoverPythonWorkspaceSources,
  selectPrunedPositionalOnlyKwargStarts,
} from "./rename-python-calls.js";
import { isPySourceFile, pyPathKey } from "./rename-python-discovery.js";
import { assertSafeRename, type RenamedFileSnapshot } from "./rename-safety.js";
import { probeFileIdentityKey, probeVolumeCaseSensitive } from "./uri-key.js";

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
  const seenFileIds = new Set<string>();
  const staged: Array<{
    canonicalFilePath: string;
    file_path: string;
    sourceText: string;
    rawEdits: unknown[];
    applied: ReturnType<typeof applyTextEdits>;
  }> = [];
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
    // 按目标文件系统真实文件 ID（dev:ino）去重：同一文件的合法别名不得重复编辑，
    // 而 Windows/Linux 上不同文件 ID 的 NFC/NFD 同形文件保持独立允许同时编辑。
    const fileId =
      (await probeFileIdentityKey(canonicalFilePath)) ?? normalizeDocumentUriKey(source.uri);
    if (
      !file_path ||
      file_path.trim() !== file_path ||
      /[\r\n]/u.test(file_path) ||
      seenFileIds.has(fileId) ||
      staged.some((f) => f.file_path === file_path)
    ) {
      return unsupportedEditPreview();
    }
    seenFileIds.add(fileId);
    const applied = applyTextEdits(source.text, list);
    staged.push({ canonicalFilePath, file_path, sourceText: source.text, rawEdits: list, applied });
  }
  if (
    request.operation === "previewRename" &&
    staged.some((item) => isPySourceFile(item.canonicalFilePath))
  ) {
    const prunedByFile = selectPrunedPositionalOnlyKwargStarts({
      workspaceRoot: request.workspaceRoot,
      entries: staged.map((item) => ({
        filePath: item.canonicalFilePath,
        before: item.applied.before,
        spans: item.applied.spans,
      })),
      analyze: analyzePython,
    });
    if (prunedByFile.size > 0) {
      for (const item of staged) {
        const skip = prunedByFile.get(pyPathKey(item.canonicalFilePath));
        if (skip?.size) item.applied = applyTextEdits(item.sourceText, item.rawEdits, skip);
      }
    }
  }
  for (const item of staged) {
    const { before, after, spans } = item.applied;
    if (before === after) continue;
    snapshots.push({ filePath: item.canonicalFilePath, before, after, spans });
    files.push({ file_path: item.file_path, before: hash(before), after: hash(after) });
    patch.push("*** Update File: " + item.file_path, ...buildUniquePatchHunk(before, after));
  }
  if (!files.length) return { files, text: "" };
  if (request.operation === "previewRename" && request.query) {
    const extraPython = snapshots.some((s) => isPySourceFile(s.filePath))
      ? await discoverPythonWorkspaceSources(
          request.workspaceRoot,
          snapshots.map((s) => s.filePath),
          signal,
        )
      : undefined;
    assertSafeRename({
      workspaceRoot: request.workspaceRoot,
      anchorFilePath: request.filePath,
      newName: request.query,
      files: snapshots,
      typescriptPath,
      extraPython,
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
  // 按目标光标位置优先过滤全量诊断再切片，确保第 51 条及以后位置的错误仍可完整提供修复上下文。
  const report = await queryDiagnostics(connection, caps, uri, version, signal, 0, position);
  const point = ({ line, character }: typeof position) => ({
    line: line - 1,
    character: character - 1,
  });
  const diagnostics = (report.diagnostics ?? []).map((d) => ({
    ...d,
    code: d.code && /^\d+$/u.test(d.code) ? Number(d.code) : d.code,
    range: { start: point(d.range.start), end: point(d.range.end) },
  }));
  const range = diagnostics[0]?.range ?? { start: position, end: position };
  const response = await connection.request(
    "textDocument/codeAction",
    { textDocument, range, context: { diagnostics, only: ["quickfix"] } },
    signal,
  );
  // 服务返回 null 与 [] 都只是“没有建议”，不能抹掉诊断阶段的覆盖范围信息。
  const value = response === null ? [] : response;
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
    result.omitted = report.omitted;
    result.truncated = report.truncated;
    const reasons = new Set<NonNullable<LspResult["reasons"]>[number]>(report.reasons);
    if (value.length > 5) {
      result.truncated = true;
      result.omitted += value.length - 5;
      reasons.add("output_limit");
    }
    if (reasons.size) {
      result.status = "partial";
      result.reasons = [...reasons];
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
