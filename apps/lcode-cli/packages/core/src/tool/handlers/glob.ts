import { projectPathApi } from "../project-routing.js";
// ============================================================
// Glob Tool Handler
// ============================================================

import {
  CoreErrorType,
  GlobInputJsonSchema,
  GlobInputSchema,
  GlobOutputJsonSchema,
  GlobOutputSchema,
  createCoreError,
  type GlobInput,
  type GlobOutput,
  type TraceContext,
} from "@lcode/contracts";
import { resolveToolWorkingDirectory, resolveWorkspacePath } from "../path-policy.js";
import type { ToolEntry, ToolHandler } from "../types.js";
import { rethrowSearchTargetError } from "./file-target-recovery.js";
import { attachToolExecutionTelemetry } from "./tool-perf.js";

const DEFAULT_GLOB_RESULTS = 30;
const MAX_GLOB_MODEL_BYTES = 100_000;
const GLOB_TOOL_DESCRIPTION =
  'Find file paths by name in a confirmed directory. Pass the directory in path and a pattern such as "**/*.js" separately. Use Read on a returned file and Grep for content searches. Search uses ripgrep ignore rules and explicit glob precedence. Defaults to 30 paths, sorted by modification time. Continue with offset/limit for complete searches; incomplete results require a narrower directory/pattern. Emit independent Glob calls across separate directories or patterns together in the same response.';

const globHandler: ToolHandler = async (input, context) => {
  const {
    pattern,
    path,
    limit = DEFAULT_GLOB_RESULTS,
    offset = 0,
  } = GlobInputSchema.parse(input) as GlobInput;
  const fileSystemPort = context.fileSystemPort;

  if (!fileSystemPort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "FileSystemPort is not configured for Glob tool",
      {
        context: {
          toolCallId: context.toolCallId,
          toolName: "Glob",
        },
        recoverable: false,
      },
    );
  }

  const searchPath = path
    ? resolveWorkspacePath({
        inputPath: path,
        operation: "read",
        workingDirectory: context.workingDirectory,
        workspaceRoot: context.workspaceRoot,
      })
    : resolveToolWorkingDirectory(undefined, {
        operation: "read",
        workingDirectory: context.workingDirectory,
        workspaceRoot: context.workspaceRoot,
      });

  const result = await fileSystemPort
    .searchFiles(
      {
        path: searchPath,
        pattern,
        maxResults: limit,
        offset,
        trace: {
          traceId: context.traceId,
          spanId: context.spanId,
          parentSpanId: context.parentSpanId,
          sessionId: context.sessionId,
          turnId: context.turnId,
        } as unknown as TraceContext,
      },
      { signal: context.abortSignal },
    )
    .catch((error: unknown) => rethrowSearchTargetError(error, "Glob", searchPath));

  const filenames = result.files.map((filePath) =>
    toDisplayPath(filePath, context.workingDirectory),
  );

  const output = {
    appliedLimit: limit,
    appliedOffset: offset,
    durationMs: result.durationMs,
    numFiles: filenames.length,
    filenames,
    truncated: result.truncated,
    ...(result.incompleteReason ? { incompleteReason: result.incompleteReason } : {}),
  } satisfies GlobOutput;
  return attachToolExecutionTelemetry(
    output,
    result.backend ? { backend: result.backend } : undefined,
  );
};

export const globToolEntry: ToolEntry = {
  capability:
    "Find files by glob pattern through the file-system adapter without reading file contents",
  metadata: {
    name: "Glob",
    description: GLOB_TOOL_DESCRIPTION,
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: 30000,
    maxOutputBytes: MAX_GLOB_MODEL_BYTES,
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: false,
  },
  handler: globHandler,
  inputSchema: GlobInputJsonSchema,
  outputSchema: GlobOutputJsonSchema,
  runtimeInputSchema: GlobInputSchema,
  runtimeOutputSchema: GlobOutputSchema,
  formatModelContent: formatGlobModelContent,
  permission: {
    permission: "read",
    reason: "Glob only lists file paths and has no external side effects",
    riskLevel: "low",
    sideEffectScope: "none",
    needsApproval: false,
    patternSources: ["path", "input"],
    alwaysAllowPatternSources: ["path", "input"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: MAX_GLOB_MODEL_BYTES,
    maxModelBytes: MAX_GLOB_MODEL_BYTES,
    strategy: "artifact",
    preview: {
      maxBytes: MAX_GLOB_MODEL_BYTES,
      direction: "head",
    },
    artifact: {
      enabled: true,
      retention: "session",
    },
  },
  timeout: {
    defaultMs: 30000,
    maxMs: 30000,
    allowCallOverride: false,
  },
  cancellation: {
    supported: true,
    cleanup: "none",
    userVisibleMessage: "Glob was cancelled before file matches were returned",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};

function formatGlobModelContent(output: unknown): string {
  const result = output as GlobOutput;
  const filenames = result.filenames ?? [];
  if (result.incompleteReason) {
    return `[Search incomplete: ${result.incompleteReason}. Narrow path/pattern and retry.]\n\n${filenames.join("\n") || "No results available from the scanned portion."}`;
  }
  if (filenames.length === 0) return "No files found";

  const lines = [...filenames];
  if (result.truncated) {
    const nextOffset = (result.appliedOffset ?? 0) + filenames.length;
    lines.push(
      `(Results are truncated. Narrow path/pattern or continue with offset: ${nextOffset}, limit: ${result.appliedLimit ?? DEFAULT_GLOB_RESULTS}.)`,
    );
  }
  return lines.join("\n");
}

function toDisplayPath(filePath: string, workingDirectory: string): string {
  const { relative, isAbsolute, sep } = projectPathApi(workingDirectory);
  const relativePath = relative(workingDirectory, filePath);
  if (relativePath && !relativePath.startsWith("..") && !isAbsolute(relativePath)) {
    return relativePath.split(sep).join("/");
  }
  return filePath;
}
