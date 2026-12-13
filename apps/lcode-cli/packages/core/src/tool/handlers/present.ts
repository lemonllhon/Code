import {
  CoreErrorType,
  PRESENT_TOOL_NAME,
  PresentInputJsonSchema,
  PresentInputSchema,
  PresentOutputJsonSchema,
  PresentOutputSchema,
  createCoreError,
  type ModelMessageContent,
  type PresentInput,
  type PresentOutput,
} from "@lcode/contracts";
import { resolveWorkspacePath } from "../path-policy.js";
import type { ToolEntry, ToolHandler } from "../types.js";

const PRESENT_MAX_OUTPUT_BYTES = 16_000;

const PRESENT_DESCRIPTION = [
  "Declares 1 to 8 existing regular files as final deliverables to surface directly as preview cards in the user's conversation UI.",
  "",
  "- Call `Present` once generated or edited deliverable files (such as Markdown reports, HTML dashboards/pages, PDF/Office artifacts, charts, or standalone data/code deliverables) are finalized on disk.",
  "- Especially recommended when files were created or transformed via `Bash` scripts/generators so the UI renders rich deliverable preview cards deterministically without relying on prose regex extraction.",
  "- Read-only and zero side effects: validates file existence and size without copying or streaming file contents.",
].join("\n");

function resolveBatchMemberId(parsed: PresentInput, toolCallId: string): string | undefined {
  const distinct = new Set<string>();
  if (parsed.projectMemberId) {
    distinct.add(parsed.projectMemberId);
  }
  for (const item of parsed.files) {
    if (item.projectMemberId) {
      distinct.add(item.projectMemberId);
    }
  }
  if (distinct.size > 1) {
    throw createCoreError(
      CoreErrorType.ToolExecutionFailed,
      "All files in a single Present call must target the same projectMemberId; call Present separately per project member.",
      {
        context: { toolCallId, toolName: PRESENT_TOOL_NAME },
        recoverable: true,
      },
    );
  }
  return distinct.values().next().value;
}

const presentHandler: ToolHandler = async (input, context) => {
  const parsed = PresentInputSchema.parse(input) as PresentInput;
  context.abortSignal?.throwIfAborted();

  if (!context.fileSystemPort?.stat) {
    throw createCoreError(
      CoreErrorType.ToolExecutionFailed,
      "Present requires file-system stat support in the active execution context",
      {
        context: { toolCallId: context.toolCallId, toolName: PRESENT_TOOL_NAME },
        recoverable: false,
      },
    );
  }

  const batchMemberId = resolveBatchMemberId(parsed, String(context.toolCallId));
  const files: PresentOutput["files"] = [];

  for (const item of parsed.files) {
    context.abortSignal?.throwIfAborted();
    const trimmedPath = item.file_path.trim();
    if (!trimmedPath) {
      throw createCoreError(
        CoreErrorType.ToolExecutionFailed,
        "Present requires a non-empty file_path for every deliverable",
        {
          context: { toolCallId: context.toolCallId, toolName: PRESENT_TOOL_NAME },
          recoverable: true,
        },
      );
    }

    const resolvedPath = resolveWorkspacePath({
      inputPath: trimmedPath,
      operation: "read",
      workingDirectory: context.workingDirectory,
      workspaceRoot: context.workspaceRoot,
    });
    let info: Awaited<ReturnType<NonNullable<typeof context.fileSystemPort>["stat"]>> | null =
      null;
    try {
      info = await context.fileSystemPort.stat({ path: resolvedPath });
    } catch (error) {
      const code = (error as { code?: unknown } | undefined)?.code;
      if (code === "ENOENT" || code === "NOT_FOUND") {
        info = null;
      } else {
        throw error;
      }
    }
    if (!info || info.kind === "missing") {
      throw createCoreError(
        CoreErrorType.ToolExecutionFailed,
        `Cannot present "${item.file_path}": file does not exist at "${resolvedPath}". Create or verify the file path first.`,
        {
          context: {
            path: resolvedPath,
            toolCallId: context.toolCallId,
            toolName: PRESENT_TOOL_NAME,
          },
          recoverable: true,
        },
      );
    }
    if (info.kind !== "file") {
      throw createCoreError(
        CoreErrorType.ToolExecutionFailed,
        `Cannot present "${item.file_path}": target is a ${info.kind}, expected a regular file.`,
        {
          context: {
            kind: info.kind,
            path: resolvedPath,
            toolCallId: context.toolCallId,
            toolName: PRESENT_TOOL_NAME,
          },
          recoverable: true,
        },
      );
    }

    const effectiveMemberId = item.projectMemberId ?? batchMemberId;
    files.push({
      file_path: resolvedPath,
      size_bytes: Math.max(0, Math.trunc(info.sizeBytes)),
      ...(item.title ? { title: item.title } : {}),
      ...(item.description ? { description: item.description } : {}),
      ...(effectiveMemberId ? { projectMemberId: effectiveMemberId } : {}),
    });
  }

  return { files } satisfies PresentOutput;
};

function formatPresentModelContent(output: unknown): ModelMessageContent {
  const parsed = PresentOutputSchema.safeParse(output);
  if (!parsed.success) {
    return "Deliverables presented.";
  }
  return parsed.data.files
    .map((file) =>
      file.title
        ? `Presented ${file.file_path} ("${file.title}", ${file.size_bytes} bytes)`
        : `Presented ${file.file_path} (${file.size_bytes} bytes)`,
    )
    .join("\n");
}

export const presentToolEntry: ToolEntry = {
  capability: "Declare existing regular files as final user-facing deliverables for preview cards",
  metadata: {
    name: PRESENT_TOOL_NAME,
    description: PRESENT_DESCRIPTION,
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: 10_000,
    maxOutputBytes: PRESENT_MAX_OUTPUT_BYTES,
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: false,
  },
  formatModelContent: formatPresentModelContent,
  handler: presentHandler,
  inputSchema: PresentInputJsonSchema,
  outputSchema: PresentOutputJsonSchema,
  runtimeInputSchema: PresentInputSchema,
  runtimeOutputSchema: PresentOutputSchema,
  permission: {
    permission: "read",
    reason: "Present checks deliverable file metadata within the workspace",
    riskLevel: "low",
    sideEffectScope: "none",
    needsApproval: false,
    patternSources: ["path"],
    alwaysAllowPatternSources: ["path"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: PRESENT_MAX_OUTPUT_BYTES,
    maxModelBytes: PRESENT_MAX_OUTPUT_BYTES,
    strategy: "truncate",
    preview: {
      maxBytes: PRESENT_MAX_OUTPUT_BYTES,
      direction: "head",
    },
    artifact: {
      enabled: false,
      retention: "temporary",
    },
  },
  timeout: {
    defaultMs: 10_000,
    maxMs: 15_000,
    allowCallOverride: false,
  },
  cancellation: {
    supported: true,
    cleanup: "none",
    userVisibleMessage: "Deliverable presentation was cancelled",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
