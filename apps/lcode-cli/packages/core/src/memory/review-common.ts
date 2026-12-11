import {
  ProjectMemoryReviewItemSchema,
  type ProjectMemoryReviewSource,
  type TraceContext,
} from "@lcode/contracts";
import { createHash } from "node:crypto";
import { relative, resolve, sep } from "node:path";
import type { ToolExecutionContext } from "../tool/types.js";
import { resolveSafeMemoryFilePath } from "./memory-file-path.js";
import { isAbsolute } from "node:path";

export const REVIEW_SESSION_LIMIT = 8;
export const REVIEW_SESSION_CHARACTER_LIMIT = 12_000;
export const REVIEW_SESSION_TOTAL_CHARACTER_LIMIT = 64_000;
export const REVIEW_MEMORY_LIMIT = 8;
export const REVIEW_MEMORY_CHARACTER_LIMIT = 16_000;
export const REVIEW_CATALOG_CHARACTER_LIMIT = 6_000;
export const REVIEW_QUERY_CHARACTER_LIMIT = 4_000;
export const REVIEW_REQUEST_CHARACTER_LIMIT = 96_000;
export const REVIEW_REQUEST_TOKEN_LIMIT = 32_000;
export const REVIEW_REQUEST_TOKEN_RESERVE = 1_024;
export const REVIEW_OUTPUT_TOKEN_LIMIT = 4_096;
export const REVIEW_RESPONSE_CHARACTER_LIMIT = 80_000;
const REVIEW_PATH_DEPTH_LIMIT = 8;

const SOURCE_REVISION_PATTERN = /^review-v[12]:([a-f0-9]{64}):(0|[1-9][0-9]{0,4}):([a-f0-9]{64})$/u;
const RESERVED_FILE_PATTERN = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu;
const UNSAFE_SEGMENT_PATTERN = /[. ]$|[<>"|?*\u007f\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/u;
const PROTECTED_SEGMENTS = new Set(["agents.md", "memory.md", "skill.md", "memory-state"]);

export type MemoryReviewErrorCode =
  | "unavailable"
  | "cancelled"
  | "request_timeout"
  | "invalid_query"
  | "invalid_response"
  | "output_truncated"
  | "budget_exceeded"
  | "source_unavailable"
  | "stale_source"
  | "invalid_target"
  | "model_failed";

const ERROR_MESSAGES: Record<MemoryReviewErrorCode, string> = {
  unavailable: "Memory review requires a scoped main session and bounded read capabilities.",
  cancelled: "Memory review was cancelled.",
  request_timeout: "Memory review work segment exceeded its request deadline.",
  invalid_query: "Memory review query is empty or exceeds its budget.",
  invalid_response: "Memory review model response is not a valid evidence-backed proposal.",
  output_truncated:
    "Memory review auxiliary model output reached its limit; no changes were saved.",
  budget_exceeded: "Memory review exceeded its bounded evidence or model budget.",
  source_unavailable: "Memory review evidence is unavailable or outside the current scope.",
  stale_source: "Memory review evidence changed; create a new review before applying it.",
  invalid_target:
    "Memory review target is unsafe or was not completely read in the frozen evidence.",
  model_failed: "Memory review auxiliary model request failed.",
};

export class MemoryReviewError extends Error {
  constructor(
    readonly code: MemoryReviewErrorCode,
    readonly phase?: "admission" | "generation" | "verification" | "commit" | "finish",
    readonly reason?: string,
    readonly budget?: { actual: number; limit: number },
  ) {
    super(ERROR_MESSAGES[code]);
    this.name = code === "cancelled" ? "AbortError" : "MemoryReviewError";
  }
}

/** 只标注提交前的证据读取失败，不能把提交阶段的异常报告为零写入。 */
export async function runReviewModelPhase<T>(
  phase: "generation" | "verification",
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof MemoryReviewError && error.code === "source_unavailable" && !error.phase)
      throw new MemoryReviewError(error.code, phase, error.reason, error.budget);
    throw error;
  }
}

export interface FrozenReviewSource {
  source: ProjectMemoryReviewSource;
  content: string;
  expectedHash?: string;
  partial: boolean;
}

export function throwIfReviewAborted(context: ToolExecutionContext): void {
  // 原始 abort reason 可能包含用户正文或底层地址，公开错误只保留固定语义。
  if (context.abortSignal.aborted) throw reviewAbortError(context);
}

function reviewAbortError(context: ToolExecutionContext): MemoryReviewError {
  const reason: unknown = context.abortSignal.reason;
  return new MemoryReviewError(
    reason instanceof Error && reason.name === "TimeoutError" ? "request_timeout" : "cancelled",
  );
}

/** SessionStore 尚无 signal 入参；等待可取消，且取消后不得继续发出新的 I/O。 */
export function reviewIO<T>(
  context: ToolExecutionContext,
  run: () => Promise<T>,
  failureCode: MemoryReviewErrorCode = "source_unavailable",
): Promise<T> {
  throwIfReviewAborted(context);
  return new Promise<T>((resolveResult, reject) => {
    const signal = context.abortSignal;
    const aborted = () => reject(reviewAbortError(context));
    signal.addEventListener("abort", aborted, { once: true });
    Promise.resolve()
      .then(() => {
        throwIfReviewAborted(context);
        return run();
      })
      .then(
        (value) => {
          signal.removeEventListener("abort", aborted);
          if (signal.aborted) aborted();
          else resolveResult(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", aborted);
          // 不把 port/provider 原始错误、cause 或正文带入上层日志。
          reject(
            signal.aborted
              ? reviewAbortError(context)
              : error instanceof MemoryReviewError
                ? error
                : new MemoryReviewError(failureCode),
          );
        },
      );
  });
}

export function reviewTrace(context: ToolExecutionContext): TraceContext {
  return (
    context.traceContext ??
    ({
      traceId: context.traceId,
      spanId: context.spanId,
      parentSpanId: context.parentSpanId,
      sessionId: context.sessionId,
      turnId: context.turnId,
    } as TraceContext)
  );
}

export function assertReviewCapabilities(context: ToolExecutionContext): void {
  throwIfReviewAborted(context);
  if (
    !context.fileSystemPort ||
    !context.memoryRoot ||
    !isAbsolute(context.memoryRoot) ||
    !isAbsolute(context.workspaceRoot) ||
    (context.reviewMode === "incremental"
      ? !(
          context.sessionStore?.readMemoryReviewEvidence ||
          context.sessionStore?.readTranscriptWindow
        )
      : context.sessionMemoryCommandId
        ? !context.sessionStore?.readTranscriptWindow
        : !context.sessionStore?.readTranscriptSnapshot) ||
    context.runtimeScope === "subagent" ||
    context.automationTurn ||
    (context.reviewMode === "incremental" &&
      (!context.reviewBoundary ||
        context.reviewBoundary.sessionId !== context.sessionId ||
        !context.reviewBoundary.messageId)) ||
    (context.remoteSessionId && !context.workspaceIdentity?.trim())
  ) {
    throw new MemoryReviewError("unavailable");
  }
}

export function reviewHash(value: unknown): string {
  return `sha256:${createHash("sha256")
    .update(JSON.stringify(stableValue(value)))
    .digest("hex")}`;
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, stableValue(entry)]),
    );
  }
  return value;
}

function scopeHash(context: ToolExecutionContext): string {
  return reviewHash({
    workspace: context.workspaceIdentity?.trim() || resolve(context.workspaceRoot),
    memoryRoot: resolve(context.memoryRoot!),
  }).slice("sha256:".length);
}

function sourceId(
  context: ToolExecutionContext,
  kind: ProjectMemoryReviewSource["kind"],
  reference: string,
  boundaryMessageId?: string,
  projection?: ProjectMemoryReviewSource["projection"],
  segment?: ProjectMemoryReviewSource["segment"],
  memoryRange?: ProjectMemoryReviewSource["memoryRange"],
): string {
  const identity = [scopeHash(context), kind, reference];
  if (boundaryMessageId || projection) identity.push(boundaryMessageId ?? "", projection ?? "");
  // schema 会重排字段；来源身份必须与对象插入顺序无关，否则生成后会误报 stale。
  if (segment) identity.push(reviewHash(segment));
  if (memoryRange) identity.push(reviewHash(memoryRange));
  return `source_${reviewHash(identity).slice("sha256:".length)}`;
}

export function createReviewSource(input: {
  context: ToolExecutionContext;
  kind: ProjectMemoryReviewSource["kind"];
  reference: string;
  characterLimit: number;
  material: unknown;
  boundaryMessageId?: string;
  projection?: ProjectMemoryReviewSource["projection"];
  segment?: ProjectMemoryReviewSource["segment"];
  memoryRange?: ProjectMemoryReviewSource["memoryRange"];
}): ProjectMemoryReviewSource {
  const scope = scopeHash(input.context);
  const digest = reviewHash([
    scope,
    input.kind,
    input.reference,
    input.characterLimit,
    input.material,
    ...(input.segment ? [input.segment] : []),
    ...(input.memoryRange ? [input.memoryRange] : []),
    ...(input.boundaryMessageId || input.projection
      ? [input.boundaryMessageId ?? "", input.projection ?? ""]
      : []),
  ]);
  return {
    id: sourceId(
      input.context,
      input.kind,
      input.reference,
      input.boundaryMessageId,
      input.projection,
      input.segment,
      input.memoryRange,
    ),
    kind: input.kind,
    reference: input.reference,
    revision: `review-v${input.segment || input.memoryRange ? 2 : 1}:${scope}:${input.characterLimit}:${digest.slice("sha256:".length)}`,
    ...(input.boundaryMessageId ? { boundaryMessageId: input.boundaryMessageId } : {}),
    ...(input.projection ? { projection: input.projection } : {}),
    ...(input.segment ? { segment: input.segment } : {}),
    ...(input.memoryRange ? { memoryRange: input.memoryRange } : {}),
  };
}

export function reviewSourceCharacterLimit(
  source: ProjectMemoryReviewSource,
  context: ToolExecutionContext,
): number {
  const match = SOURCE_REVISION_PATTERN.exec(source.revision);
  const limit = Number(match?.[2]);
  if (
    !match ||
    source.revision.startsWith("review-v2:") !== Boolean(source.segment || source.memoryRange) ||
    match[1] !== scopeHash(context) ||
    source.id !==
      sourceId(
        context,
        source.kind,
        source.reference,
        source.boundaryMessageId,
        source.projection,
        source.segment,
        source.memoryRange,
      ) ||
    (source.projection && (source.kind !== "session" || !source.boundaryMessageId)) ||
    (source.boundaryMessageId && source.kind !== "session") ||
    (source.kind === "session"
      ? limit < 1 || limit > (source.segment?.maxCharacters ?? REVIEW_SESSION_CHARACTER_LIMIT)
      : limit !== 0)
  ) {
    throw new MemoryReviewError("stale_source");
  }
  return limit;
}

export function reviewFileName(root: string, filePath: string): string {
  const name = relative(resolve(root), resolve(filePath)).split(sep).join("/");
  assertSafeReviewFileName(name, root);
  return name;
}

export function assertSafeReviewFileName(fileName: string, root: string): string {
  const parts = fileName.split("/");
  if (
    !ProjectMemoryReviewItemSchema.shape.fileName.safeParse(fileName).success ||
    parts.length > REVIEW_PATH_DEPTH_LIMIT ||
    parts.some(
      (part) =>
        part.startsWith(".") ||
        RESERVED_FILE_PATTERN.test(part) ||
        UNSAFE_SEGMENT_PATTERN.test(part) ||
        PROTECTED_SEGMENTS.has(part.toLowerCase()),
    )
  ) {
    throw new MemoryReviewError("invalid_target");
  }
  const result = resolveSafeMemoryFilePath({
    filePath: fileName,
    rootDir: root,
    workingDirectory: root,
    workspaceRoot: root,
  });
  if (!result) throw new MemoryReviewError("invalid_target");
  return result;
}

const MAX_SURROUNDING_FENCE_PROSE_CHARS = 512;

/**
 * 提取复盘/独立核验模型的唯一 JSON 载荷：
 * 1. 纯裸 JSON 对象（首尾为 `{` 与 `}`）；
 * 2. 整段唯一闭合的 ``` / ```json 围栏；
 * 3. 带少量纯说明文字（<= 512 字符、不含 `{`/`[` 或额外 ```）的唯一闭合 ```json 围栏。
 * 任何非围栏内嵌 JSON、多围栏歧义、未闭合围栏或超长说明一律按 invalid_response 拒绝。
 */
export function extractReviewJsonPayload(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) throw new MemoryReviewError("invalid_response");
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    return trimmed;
  }

  const lines = trimmed.split(/\r?\n/u);
  const fenceIndices: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]!.trimStart().startsWith("```")) {
      fenceIndices.push(i);
    }
  }
  if (fenceIndices.length !== 2) {
    throw new MemoryReviewError("invalid_response");
  }
  const [openIdx, closeIdx] = fenceIndices as [number, number];
  if (closeIdx <= openIdx + 1) {
    throw new MemoryReviewError("invalid_response");
  }
  const openLine = lines[openIdx]!.trim();
  const closeLine = lines[closeIdx]!.trim();
  if (closeLine !== "```") {
    throw new MemoryReviewError("invalid_response");
  }
  const hasSurroundingLines = openIdx > 0 || closeIdx < lines.length - 1;
  if (hasSurroundingLines) {
    if (!/^```json$/iu.test(openLine)) {
      throw new MemoryReviewError("invalid_response");
    }
    const commentary = [...lines.slice(0, openIdx), ...lines.slice(closeIdx + 1)].join("\n").trim();
    if (
      commentary.length > MAX_SURROUNDING_FENCE_PROSE_CHARS ||
      commentary.includes("```") ||
      commentary.includes("{") ||
      commentary.includes("[")
    ) {
      throw new MemoryReviewError("invalid_response");
    }
  } else if (!/^```(?:json)?$/iu.test(openLine)) {
    throw new MemoryReviewError("invalid_response");
  }

  return lines.slice(openIdx + 1, closeIdx).join("\n");
}
