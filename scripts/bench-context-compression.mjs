// Offline synthetic comparison. No models, credentials, network or real transcripts.
import { performance } from "node:perf_hooks";
import { maybeLocalMicrocompactRuntimeEntries } from "../apps/lcode-cli/packages/core/src/runtime/helpers/compact.ts";
import { shouldAutoCompact } from "../apps/lcode-cli/packages/core/src/compact/policy.ts";
import { buildDefaultMicrocompactThreshold } from "../apps/lcode-cli/packages/core/src/compact/microcompact.ts";
import {
  toolResultContentHash,
  ARCHIVED_TOOL_RESULT_PREFIX,
} from "../apps/lcode-cli/packages/core/src/compact/tool-result-reference.ts";

const entries = Array.from({ length: 100 }, (_, index) => [
  {
    message: {
      role: "assistant",
      content: "inspect",
      toolCalls: [
        { id: `fixture-${index}`, name: "Read", input: { file_path: `fixture-${index}.ts` } },
      ],
    },
  },
  {
    message: {
      role: "tool",
      toolCallId: `fixture-${index}`,
      toolName: "Read",
      content: JSON.stringify({
        version: "fixture-v1",
        lines: Array(500).fill("synthetic source line"),
      }),
    },
  },
]).flat();
// Give the three policies the same non-tool working set and exact protected facts.
for (let i = 0; i < 12; i++)
  entries.unshift(
    { message: { role: "user", content: `requirement-${i}: preserve provider and memory` } },
    { message: { role: "assistant", content: "synthetic analysis ".repeat(2_000) } },
  );
entries.push({
  message: {
    role: "tool",
    toolCallId: "failed",
    toolName: "Bash",
    isError: true,
    content: "fixture-error: build failed",
  },
});
entries.push({ message: { role: "user", content: "latest-correction: preserve reasoning level" } });
const originals = new Map(
  entries
    .filter((entry) => entry.message.role === "tool")
    .map((entry) => [entry.message.toolCallId, entry.message.content]),
);
const runs = 20;
const bytes = (value) => Buffer.byteLength(JSON.stringify(value), "utf8");
const rows = [128_000, 192_000, 256_000].map((workingContextTokens) => {
  const config = { contextWindow: 1_000_000, workingContextTokens, maxOutputTokens: 32_000 };
  const before = shouldAutoCompact({ messages: entries.map((entry) => entry.message), config });
  const samples = [];
  let last;
  for (let index = 0; index < runs + 3; index++) {
    const started = performance.now();
    last = maybeLocalMicrocompactRuntimeEntries({
      entries,
      sessionId: "benchmark-fixture",
      config: { thresholdTokens: buildDefaultMicrocompactThreshold(before.threshold) },
    });
    if (index >= 3) samples.push(performance.now() - started);
  }
  samples.sort((a, b) => a - b);
  const retained = last.entries.map((entry) => entry.message);
  const after = shouldAutoCompact({ messages: retained, config });
  const idle = shouldAutoCompact({
    messages: retained,
    config: { ...config, workingContextTokens: workingContextTokens * 0.8 },
  });
  const archived = retained.filter(
    (message) =>
      typeof message.content === "string" &&
      message.content.startsWith(ARCHIVED_TOOL_RESULT_PREFIX),
  );
  const resolved = archived.filter((message) => {
    const original = originals.get(message.toolCallId);
    return (
      original !== undefined &&
      message.content.includes(`"contentHash":"${toolResultContentHash(original)}"`)
    );
  });
  const protectedFacts = entries
    .filter((entry) => entry.message.role === "user" || entry.message.isError)
    .map((entry) => entry.message.content);
  const recent = entries
    .filter((entry) => entry.message.role === "tool" && !entry.message.isError)
    .slice(-5);
  return {
    workingContextTokens,
    inputBytes: bytes(entries),
    activeBytes: bytes(last.entries),
    estimatedTokensBefore: before.estimatedTokenCount,
    estimatedTokensAfter: after.estimatedTokenCount,
    softThreshold: after.threshold,
    softSummaryEligible: after.shouldCompact,
    idleThreshold: idle.threshold,
    idleSummaryEligible: idle.shouldCompact,
    capacitySafeFirstSend: after.tokenCount < after.capacityThreshold,
    archivedResults: archived.length,
    exactArchiveReferences: resolved.length,
    protectedFacts: protectedFacts.length,
    exactProtectedFacts: protectedFacts.filter((fact) =>
      retained.some((message) => message.content === fact),
    ).length,
    recentResultsIntact: recent.every((entry) =>
      retained.some((message) => message.content === entry.message.content),
    ),
    localWorkMs: {
      median: samples[Math.floor(samples.length / 2)],
      p95: samples[Math.floor(samples.length * 0.95)],
    },
  };
});
process.stdout.write(
  `${JSON.stringify(
    {
      kind: "offline_synthetic_budget_matrix",
      runs,
      rows,
      limitations:
        "Local policy, exact fixture fact/reference retention and serialized bytes only. No model summary, semantic quality, measured recall calls, provider tokens, cost, TTFT, allocations or heap/RSS claim.",
    },
    null,
    2,
  )}\n`,
);
