// Offline synthetic benchmark. No models, credentials, network, real transcripts or output files.
import { performance } from "node:perf_hooks";
import { maybeLocalMicrocompactRuntimeEntries } from "../apps/lcode-cli/packages/core/src/runtime/helpers/compact.ts";
import { collectContextSourceStatistics } from "../apps/lcode-cli/packages/core/src/context/source-statistics.ts";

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
const runs = 20;
const samples = [];
let last;
for (let index = 0; index < runs + 3; index++) {
  const started = performance.now();
  last = maybeLocalMicrocompactRuntimeEntries({
    entries,
    sessionId: "benchmark-fixture",
    config: { thresholdTokens: 1 },
  });
  collectContextSourceStatistics([], last.entries);
  if (index >= 3) samples.push(performance.now() - started);
}
samples.sort((a, b) => a - b);
const bytes = (value) => Buffer.byteLength(JSON.stringify(value), "utf8");
process.stdout.write(
  `${JSON.stringify(
    {
      kind: "offline_synthetic",
      runs,
      inputBytes: bytes(entries),
      activeBytes: bytes(last.entries),
      clearedResults: last.payload?.clearedMessageCount ?? 0,
      estimatedTokensBefore: last.payload?.preMicrocompactTokenCount,
      estimatedTokensAfter: last.payload?.postMicrocompactTokenCount,
      localWorkMs: {
        median: samples[Math.floor(samples.length / 2)],
        p95: samples[Math.floor(samples.length * 0.95)],
      },
      limitations:
        "Synthetic local CPU and serialized active payload only; no provider tokens, cost, TTFT, quality or RSS claim.",
    },
    null,
    2,
  )}\n`,
);
