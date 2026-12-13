import { createHash } from "node:crypto";
import type {
  CommandExecutionTelemetry,
  ExecutionEngineKind,
  ToolBackendTelemetry,
  ToolExecutionTelemetry,
} from "@lcode/contracts";
import type { ToolExecutionContext } from "../types.js";
import { analyzeBashCommand } from "./bash-command-parser.js";
import { BASH_COMMAND_REGISTRY } from "./generated/bash-command-registry.js";

const COMMAND_HASH_LENGTH = 16;
const COMMAND_HASH_EDGE_CHARS = 4096;
const COMMAND_CLASSIFY_PREFIX_CHARS = 2048;
const MAX_COMMAND_IDENTITY_PARSE_CHARS = 8 * 1024;

export function roundNonNegativeMs(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  return Math.max(0, Math.round(ms));
}

export function elapsedMsSince(startedAt: number): number {
  return roundNonNegativeMs(Date.now() - startedAt);
}

export function commandHash(command: string): string {
  const hash = createHash("sha256");
  hash.update(String(command.length));
  hash.update("\0");
  hash.update(command.slice(0, COMMAND_HASH_EDGE_CHARS));
  if (command.length > COMMAND_HASH_EDGE_CHARS) {
    hash.update("\0");
    hash.update(command.slice(-COMMAND_HASH_EDGE_CHARS));
  }
  return hash.digest("hex").slice(0, COMMAND_HASH_LENGTH);
}

export function classifyCommand(command: string): string {
  // Bugfix: Bash command 可能包含超大 heredoc/inline script，遥测分类只看有界前缀，
  // 避免为了埋点复制并扫描完整命令，也避免正文里的 "npm test" 误导命令分类。
  const normalized = command.slice(0, COMMAND_CLASSIFY_PREFIX_CHARS).trimStart().toLowerCase();
  if (!normalized) return "empty";
  if (/\b(?:npm|pnpm|yarn|bun)\s+(?:test|run\s+test|vitest|jest)\b/u.test(normalized)) {
    return "test";
  }
  if (/\b(?:npm|pnpm|yarn|bun)\s+(?:install|add|update|remove)\b/u.test(normalized)) {
    return "package";
  }
  if (/\bgit\b/u.test(normalized)) return "git";
  if (/\b(?:rg|grep|find|fd)\b/u.test(normalized)) return "search";
  if (/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|compile)\b/u.test(normalized)) {
    return "build";
  }
  if (/\b(?:curl|wget|gh\s+api)\b/u.test(normalized)) return "network";
  return "other";
}

export function classifySafeCommandIdentity(
  command: string,
): Pick<CommandExecutionTelemetry, "count" | "name"> {
  // 类别和 hash 已经有界，但安全命令名仍会把完整 heredoc/inline script
  // 交给 parser。遥测不能为超大命令额外制造 O(n) CPU/内存；此时宁可少一个 count。
  if (command.length > MAX_COMMAND_IDENTITY_PARSE_CHARS) {
    return { name: "other" };
  }
  const analysis = analyzeBashCommand(command);
  const commandCount = analysis.commands.length;
  if (!command.trim()) return { count: 0, name: "empty" };
  if (analysis.hasParseErrors || analysis.hasUnsupportedSyntax || analysis.hasDynamicWords) {
    return { count: commandCount, name: "other" };
  }
  if (commandCount !== 1) {
    return {
      count: commandCount,
      name: commandCount > 1 ? "compound" : "other",
    };
  }
  const executable = basename(analysis.commands[0]?.name ?? "").toLowerCase();
  return {
    count: commandCount,
    // 隐私边界：只允许公开命令表中的静态可执行文件名进入远端 Trace；
    // 自定义脚本名和无法判定的动态表达式统一降级，绝不上传原始 token。
    name: Object.hasOwn(BASH_COMMAND_REGISTRY, executable) ? executable : "other",
  };
}

export function workspaceKind(context: ToolExecutionContext): "local" | "remote" | "unknown" {
  return context.runtimeScope === "subagent" ? "unknown" : "local";
}

export function fileByteCount(content: string): number {
  return Buffer.byteLength(content, "utf8");
}

export function readToolExecutionTelemetry(output: unknown): ToolExecutionTelemetry | undefined {
  if (typeof output !== "object" || output === null || Array.isArray(output)) {
    return undefined;
  }
  const perf = (output as { perf?: unknown }).perf;
  if (typeof perf !== "object" || perf === null || Array.isArray(perf)) {
    return undefined;
  }
  return compactToolExecutionTelemetry(perf as ToolExecutionTelemetry);
}

export function compactToolExecutionTelemetry(
  perf: ToolExecutionTelemetry,
): ToolExecutionTelemetry | undefined {
  const compact: ToolExecutionTelemetry = {
    ...(perf.totalMs !== undefined ? { totalMs: perf.totalMs } : {}),
    ...(perf.permissionWaitMs !== undefined ? { permissionWaitMs: perf.permissionWaitMs } : {}),
    ...(perf.backend !== undefined ? { backend: perf.backend } : {}),
    ...(perf.detail ? { detail: perf.detail } : {}),
  };
  return Object.keys(compact).length > 0 ? compact : undefined;
}

export function mergeToolExecutionTelemetry(
  ...items: (ToolExecutionTelemetry | undefined)[]
): ToolExecutionTelemetry | undefined {
  return compactToolExecutionTelemetry(Object.assign({}, ...items));
}

export function attachToolExecutionTelemetry<T extends object>(
  output: T,
  perf: ToolExecutionTelemetry | undefined,
): T {
  if (!perf) return output;
  Object.defineProperty(output, "perf", {
    configurable: true,
    enumerable: false,
    value: perf,
    writable: true,
  });
  return output;
}

export function buildBatchExecutionTelemetry(
  orderedRaw: readonly {
    skipped: boolean;
    result?: { engine?: ExecutionEngineKind; status: string; exitCode?: number };
  }[],
  backend: ToolBackendTelemetry,
): ToolExecutionTelemetry {
  let builtinCount = 0;
  let externalCount = 0;
  let nodeCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  for (const entry of orderedRaw) {
    if (entry.skipped || !entry.result) {
      skippedCount += 1;
      continue;
    }
    const engine = entry.result.engine ?? (backend === "node" ? "node" : "execd-external");
    if (engine === "execd-builtin") builtinCount += 1;
    else if (engine === "execd-external") externalCount += 1;
    else nodeCount += 1;
    if (
      entry.result.status !== "completed" ||
      (entry.result.exitCode !== undefined && entry.result.exitCode !== 0)
    ) {
      failedCount += 1;
    }
  }
  return {
    backend,
    detail: {
      kind: "batch",
      batch: {
        jobCount: orderedRaw.length,
        builtinCount,
        externalCount,
        nodeCount,
        skippedCount,
        failedCount,
      },
    },
  };
}

function summarizeBatchExecutionEngine(batch: {
  builtinCount: number;
  externalCount: number;
  nodeCount: number;
}): string | undefined {
  const { builtinCount, externalCount, nodeCount } = batch;
  if (builtinCount > 0 && externalCount === 0 && nodeCount === 0) return "execd-builtin";
  if (externalCount > 0 && builtinCount === 0 && nodeCount === 0) return "execd-external";
  if (builtinCount > 0 && externalCount > 0 && nodeCount === 0) return "execd-mixed";
  if (nodeCount > 0 && builtinCount === 0 && externalCount === 0) return "node";
  if (nodeCount > 0) return "mixed";
  return undefined;
}

export function toolExecutionLogFields(
  perf: ToolExecutionTelemetry | undefined,
): Record<string, string | number | boolean> {
  if (!perf) return {};
  const executionEngine =
    perf.detail?.kind === "command"
      ? perf.detail.command.engine
      : perf.detail?.kind === "batch"
        ? summarizeBatchExecutionEngine(perf.detail.batch)
        : undefined;
  const batch = perf.detail?.kind === "batch" ? perf.detail.batch : undefined;
  const lsp = perf.detail?.kind === "lsp" ? perf.detail.lsp : undefined;
  return {
    ...(executionEngine ? { executionEngine } : {}),
    ...(perf.backend ? { toolBackend: perf.backend } : {}),
    ...(batch
      ? {
          batchJobCount: batch.jobCount,
          batchBuiltinCount: batch.builtinCount,
          batchExternalCount: batch.externalCount,
          batchNodeCount: batch.nodeCount,
          batchSkippedCount: batch.skippedCount,
          batchFailedCount: batch.failedCount,
        }
      : {}),
    ...(lsp
      ? {
          lspOperation: lsp.operation,
          lspQueryCount: lsp.queryCount,
          ...(lsp.serverId !== undefined ? { lspServerId: lsp.serverId } : {}),
          ...(lsp.reused !== undefined ? { lspReused: lsp.reused } : {}),
          ...(lsp.status !== undefined ? { lspStatus: lsp.status } : {}),
          ...(lsp.batchMode !== undefined ? { lspBatchMode: lsp.batchMode } : {}),
        }
      : {}),
  };
}

function basename(value: string): string {
  return value.split(/[\\/]/u).at(-1) ?? "";
}
