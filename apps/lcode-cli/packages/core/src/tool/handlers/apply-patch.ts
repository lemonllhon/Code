// ============================================================
// ApplyPatch Tool Handler - Whole-Patch Atomic Preflight & Commit
// ============================================================

import {
  APPLY_PATCH_TOOL_NAME,
  ApplyPatchInputJsonSchema,
  ApplyPatchInputSchema,
  ApplyPatchOutputJsonSchema,
  ApplyPatchOutputSchema,
  CoreErrorType,
  EditErrorCode,
  createCoreError,
  type ApplyPatchInput,
  type ModelMessageContent,
} from "@lcode/contracts";
import { createHash } from "node:crypto";
import { previewDigest } from "./lsp-evidence.js";
import { projectPathApi } from "../project-routing.js";
import { normalizeLineEndings } from "../edit-matchers.js";
import { COMMITTED_FILE_READ_NOTICE } from "../file-freshness-guidance.js";
import { resolveWorkspacePath } from "../path-policy.js";
import { markReadFileStateNeedsContentReplay } from "../read-file-state.js";
import type { ToolEntry, ToolHandler } from "../types.js";
import {
  checkUntouchedExistingReadState,
  commitSimulatedApplyPatch,
  loadInitialSimulatedFile,
  patchFailure,
  type SimulatedFileEntry,
} from "./apply-patch-commit.js";
import { ApplyPatchParseError, applyPatchHunks, parseApplyPatch } from "./apply-patch-parser.js";
import { createMissingEditFileMessage } from "./edit-file-access.js";

const APPLY_PATCH_MAX_OUTPUT_BYTES = 32_000;

const APPLY_PATCH_DESCRIPTION = [
  "Applies a multi-file atomic patch supporting file additions, multi-hunk updates, renames/moves, and deletions.",
  "",
  "- Format: wrap operations between `*** Begin Patch` and `*** End Patch` using `*** Add File: <path>`, `*** Update File: <path>` (optional `*** Move to: <new_path>` before `@@` hunks), and `*** Delete File: <path>`.",
  "- Atomic preflight: every modified, moved, deleted, or overwritten existing file MUST have been Read in full first and remain unchanged on disk. If any file or hunk fails validation, zero files are modified on disk.",
].join("\n");

const applyPatchHandler: ToolHandler = async (input, context) => {
  const parsed = ApplyPatchInputSchema.parse(input) as ApplyPatchInput;
  if (!context.fileSystemPort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "FileSystemPort is not configured for ApplyPatch tool",
      {
        context: { toolCallId: context.toolCallId, toolName: APPLY_PATCH_TOOL_NAME },
        recoverable: false,
      },
    );
  }

  let operations;
  try {
    operations = parseApplyPatch(parsed.patch);
  } catch (error) {
    if (error instanceof ApplyPatchParseError) {
      return patchFailure(EditErrorCode.INVALID_PATH, error.message);
    }
    throw error;
  }

  if (operations.length === 0) {
    return patchFailure(EditErrorCode.NO_CHANGE, "Patch contains no file operations.");
  }

  const states = new Map<string, SimulatedFileEntry>();
  const loadFile = (path: string) =>
    loadInitialSimulatedFile(path, states, context, !!parsed.semantic);
  const orderedTouchedPaths: string[] = [];
  const markTouched = (entry: SimulatedFileEntry) => {
    if (!entry.touched) {
      entry.touched = true;
      orderedTouchedPaths.push(entry.path);
    }
  };

  // 根因：edit-preview 始终按 workspaceRoot 生成相对路径（如 `src/a.ts`），当会话 workingDirectory 处于子目录（如 `project/src`）时，
  // 此前按 workingDirectory 解析补丁头路径会错拼为 `project/src/src/a.ts` 报文件不存在。
  // 修复依据：携带 semantic 元数据时补丁内文件路径固定以 workspaceRoot 为基准；普通非语义补丁保持既有 workingDirectory 解析语义。
  const patchBaseDir = parsed.semantic ? context.workspaceRoot : context.workingDirectory;

  for (const op of operations) {
    context.abortSignal?.throwIfAborted();
    const targetPath = resolveWorkspacePath({
      inputPath: op.path,
      operation: "write",
      workingDirectory: patchBaseDir,
      workspaceRoot: context.workspaceRoot,
    });
    const loadedResult = await loadFile(targetPath);
    if (!loadedResult.ok) return loadedResult.failure;
    const loaded = loadedResult.entry;

    if (op.kind === "add") {
      if (loaded.exists) {
        const readErr = checkUntouchedExistingReadState(loaded, context);
        if (readErr) return readErr;
      }
      markTouched(loaded);
      loaded.exists = true;
      loaded.currentLfContent = normalizeLineEndings(op.content);
      continue;
    }

    if (op.kind === "delete") {
      if (!loaded.exists) {
        return patchFailure(
          EditErrorCode.FILE_NOT_EXIST,
          await createMissingEditFileMessage(targetPath, context),
        );
      }
      const readErr = checkUntouchedExistingReadState(loaded, context);
      if (readErr) return readErr;
      markTouched(loaded);
      loaded.exists = false;
      loaded.currentLfContent = null;
      continue;
    }

    if (!loaded.exists || loaded.currentLfContent === null) {
      return patchFailure(
        EditErrorCode.FILE_NOT_EXIST,
        await createMissingEditFileMessage(targetPath, context),
      );
    }
    const srcReadErr = checkUntouchedExistingReadState(loaded, context);
    if (srcReadErr) return srcReadErr;

    const destPath = op.moveTo
      ? resolveWorkspacePath({
          inputPath: op.moveTo,
          operation: "write",
          workingDirectory: patchBaseDir,
          workspaceRoot: context.workspaceRoot,
        })
      : targetPath;

    let destState = loaded;
    if (destPath !== targetPath) {
      const loadedDest = await loadFile(destPath);
      if (!loadedDest.ok) return loadedDest.failure;
      if (loadedDest.entry.exists) {
        const destReadErr = checkUntouchedExistingReadState(loadedDest.entry, context);
        if (destReadErr) return destReadErr;
      }
      destState = loadedDest.entry;
    }

    const applied = applyPatchHunks(loaded.currentLfContent, op.hunks);
    if (!applied.ok) {
      if (!loaded.touched) {
        markReadFileStateNeedsContentReplay(context.readFileState, targetPath);
      }
      return patchFailure(
        EditErrorCode.OLD_STRING_NOT_FOUND,
        `Hunk mismatch in "${op.path}" at patch line ${applied.failure.hunkLineNumber}.`,
        `Cannot apply patch to "${targetPath}": hunk at patch line ${applied.failure.hunkLineNumber} (${applied.failure.stage}) did not match file contents near: ${applied.failure.preview}`,
      );
    }

    if (destPath !== targetPath) {
      markTouched(destState);
      destState.exists = true;
      destState.currentLfContent = applied.after;
      destState.encoding = destState.encoding ?? loaded.encoding;
      destState.lineEndings = loaded.lineEndings;
      destState.movedFrom = targetPath;

      markTouched(loaded);
      loaded.exists = false;
      loaded.currentLfContent = null;
    } else {
      markTouched(loaded);
      loaded.currentLfContent = applied.after;
    }
  }

  if (parsed.semantic) {
    const { operation, file_path, line, character, query, digest } = parsed.semantic;
    const {
      workspaceRoot,
      workingDirectory,
      workspaceIdentity,
      remoteSessionId,
      abortSignal: signal,
    } = context;
    const api = projectPathApi(workspaceRoot);
    const cwdAnchorPath = resolveWorkspacePath({
      workingDirectory,
      workspaceRoot,
      inputPath: file_path,
      operation: "read",
    });
    const rootAnchorPath = resolveWorkspacePath({
      workingDirectory: workspaceRoot,
      workspaceRoot,
      inputPath: file_path,
      operation: "read",
    });
    const stale = () =>
      patchFailure(
        EditErrorCode.INVALID_PATH,
        "Semantic preview unavailable or stale. Read and preview again.",
      );
    if (!context.lspPort) return stale();
    for (const path of orderedTouchedPaths)
      if (!(await context.allowLspRead?.(path))) return stale();

    // 兼容调用方在子目录 workingDirectory 下传入相对 cwd 的锚点路径（与 LSP 调用一致）或复制 preview.files 中相对 workspaceRoot 的路径。
    const anchorCandidates =
      cwdAnchorPath === rootAnchorPath
        ? [cwdAnchorPath]
        : !states.has(cwdAnchorPath) && states.has(rootAnchorPath)
          ? [rootAnchorPath, cwdAnchorPath]
          : [cwdAnchorPath, rootAnchorPath];
    let verifiedPreview:
      | NonNullable<Awaited<ReturnType<typeof context.lspPort.query>>["preview"]>
      | undefined;
    for (const candidatePath of anchorCandidates) {
      if (!(await context.allowLspRead?.(candidatePath))) continue;
      let result;
      try {
        result = await context.lspPort.query(
          {
            operation,
            filePath: candidatePath,
            workspaceRoot,
            workspaceIdentity,
            remoteSessionId,
            position: { line: line - 1, character: character - 1 },
            query,
          },
          { signal },
        );
      } catch {
        signal?.throwIfAborted();
        continue;
      }
      const candidatePreview = result.preview;
      if (
        result.operation === operation &&
        result.status === "ok" &&
        !result.reasons?.length &&
        candidatePreview?.digest &&
        previewDigest(
          context,
          candidatePath,
          operation,
          line,
          character,
          query,
          candidatePreview.digest,
        ) === digest &&
        parsed.patch === candidatePreview.patch &&
        candidatePreview.files.length === states.size
      ) {
        verifiedPreview = candidatePreview;
        break;
      }
    }
    if (!verifiedPreview) return stale();
    const preview = verifiedPreview;
    const hash = (text: string) =>
      createHash("sha256").update(normalizeLineEndings(text)).digest("hex");
    const verified = new Set<string>();
    for (const file of preview.files) {
      const path = api.resolve(workspaceRoot, file.file_path);
      if (verified.has(path)) return stale();
      verified.add(path);
      const entry = states.get(path);
      if (
        !entry?.rawRead?.revision ||
        entry.originalContent == null ||
        entry.currentLfContent === null ||
        hash(entry.originalContent) !== file.before
      )
        return stale();
      if (hash(entry.currentLfContent) !== file.after) {
        // ApplyPatch 默认补尾换行，语义编辑须与服务预览的精确文本一致。
        if (
          !entry.currentLfContent.endsWith("\n") ||
          hash(entry.currentLfContent.slice(0, -1)) !== file.after
        )
          return stale();
        entry.currentLfContent = entry.currentLfContent.slice(0, -1);
      }
    }
    if (context.prepareEditDiagnostics) {
      for (const path of orderedTouchedPaths.slice(0, 3)) {
        const entry = states.get(path)!;
        await context.prepareEditDiagnostics(
          path,
          entry.originalContent,
          entry.currentLfContent!,
          entry.lineEndings,
        );
      }
    }
  }
  return await commitSimulatedApplyPatch({
    semantic: !!parsed.semantic,
    appliedOperations: operations.length,
    context,
    orderedTouchedPaths,
    states,
  });
};

function formatApplyPatchModelContent(output: unknown): ModelMessageContent {
  const parsed = ApplyPatchOutputSchema.safeParse(output);
  if (!parsed.success) return "Patch applied successfully.";
  const summary = parsed.data.files
    .map((file) => {
      if (file.kind === "move" && file.movedFrom) {
        return `M ${file.movedFrom} -> ${file.filePath}`;
      }
      const tag = file.kind === "add" ? "A" : file.kind === "delete" ? "D" : "U";
      const diagnostics = file.diagnostics;
      if (!diagnostics) return `${tag} ${file.filePath}`;
      const delta =
        diagnostics.status === "compared"
          ? `added=${diagnostics.added.count} existing=${diagnostics.existing.count} resolved=${diagnostics.resolved.count}`
          : "unverified";
      return `${tag} ${file.filePath} (LSP ${delta})`;
    })
    .join("\n");
  const advice = parsed.data.files.some((file) => file.diagnostics)
    ? "\nCheck unverified files and remaining diagnostics. If the issue persists, reassess the cause before retrying. Verify public changes with tests or typecheck."
    : "";
  return `Applied patch across ${parsed.data.files.length} file(s):\n${summary}${advice}${COMMITTED_FILE_READ_NOTICE}`;
}

export const applyPatchToolEntry: ToolEntry = {
  capability:
    "Apply multi-file atomic additions, updates, moves, and deletions from a structured patch",
  metadata: {
    name: APPLY_PATCH_TOOL_NAME,
    description: APPLY_PATCH_DESCRIPTION,
    readOnly: false,
    destructive: true,
    concurrentSafe: false,
    timeoutMs: 30_000,
    maxOutputBytes: APPLY_PATCH_MAX_OUTPUT_BYTES,
    sideEffectScope: "workspace",
    riskLevel: "medium",
    needsApproval: true,
  },
  formatModelContent: formatApplyPatchModelContent,
  handler: applyPatchHandler,
  inputSchema: ApplyPatchInputJsonSchema,
  outputSchema: ApplyPatchOutputJsonSchema,
  runtimeInputSchema: ApplyPatchInputSchema,
  runtimeOutputSchema: ApplyPatchOutputSchema,
  permission: {
    permission: "edit",
    reason: "ApplyPatch creates, updates, moves, or deletes workspace files",
    riskLevel: "medium",
    sideEffectScope: "workspace",
    needsApproval: true,
    patternSources: ["path"],
    alwaysAllowPatternSources: ["path"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: APPLY_PATCH_MAX_OUTPUT_BYTES,
    maxModelBytes: APPLY_PATCH_MAX_OUTPUT_BYTES,
    strategy: "truncate",
    preview: {
      maxBytes: APPLY_PATCH_MAX_OUTPUT_BYTES,
      direction: "head",
    },
    artifact: {
      enabled: false,
      retention: "temporary",
    },
  },
  timeout: {
    defaultMs: 30_000,
    maxMs: 60_000,
    allowCallOverride: false,
  },
  cancellation: {
    supported: true,
    cleanup: "none",
    userVisibleMessage: "ApplyPatch execution was cancelled",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
