import { BashOutputSchema } from "@lcode/contracts";
import { formatPersistedOutputEnvelope } from "../result-persistence-format.js";
import type { ToolEntry } from "../types.js";
import { readStringProperty } from "./bash-metadata.js";

const VERIFICATION_ARCHIVE_CHARS = 2_400;
const VERIFICATION_PREVIEW_CHARS = 1_200;
const STATIC_VERIFICATION =
  /^(?:pnpm|npm|yarn|bun)(?:\.cmd)?[ \t]+(?:--(?:dir|prefix)[ \t]+[\w./\\:-]+[ \t]+)?(?:run[ \t]+)?(?:typecheck|lint|test|fmt:check|architecture:check|verify:pre-push)$/iu;
const OUTPUT_DIAGNOSTIC = /\b(?:warn(?:ings?)?|errors?|fail(?:ed|ures?)?|deprecated)\b|[✖✗]/iu;
const ZERO_DIAGNOSTIC_COUNTS = /\b0[ \t]+(?:warnings?|errors?|failures?|failed)\b/giu;

export function verificationModelOutputEntry(
  entry: ToolEntry,
  input: unknown,
  output: unknown,
): ToolEntry | undefined {
  if (
    entry.metadata.name !== "Bash" ||
    entry.resultBudget.strategy !== "artifact" ||
    entry.resultBudget.artifact?.enabled !== true ||
    !STATIC_VERIFICATION.test(readStringProperty(input, "command")?.trim() ?? "")
  ) {
    return undefined;
  }
  const parsed = BashOutputSchema.safeParse(output);
  if (!parsed.success) return undefined;
  const result = parsed.data;
  // 成功退出也可能带诊断或交互状态。只有无诊断的静态验证输出可以换成归档尾部预览。
  if (
    result.status !== "completed" ||
    result.exitCode !== 0 ||
    result.interrupted ||
    result.timedOut ||
    result.cancelled ||
    result.isImage ||
    result.backgroundTaskId ||
    result.stdoutTruncated ||
    result.stderrTruncated ||
    result.stderr.trim() ||
    result.staleReadFileStateHint ||
    result.ghRateLimitHint ||
    result.structuredContent?.length ||
    result.stdout.length <= VERIFICATION_ARCHIVE_CHARS ||
    OUTPUT_DIAGNOSTIC.test(result.stdout.replace(ZERO_DIAGNOSTIC_COUNTS, ""))
  ) {
    return undefined;
  }
  return {
    ...entry,
    // 字符阈值使用已有 serializer 路径。归档失败时沿原契约保持完整模型输出。
    maxModelChars: VERIFICATION_ARCHIVE_CHARS,
    resultArtifactContentType: "text/plain",
    formatPersistedModelContent: ({ content, originalBytes, persistedPath }) =>
      [
        formatPersistedOutputEnvelope({
          content,
          originalBytes,
          persistedPath,
          formatBytes: (size) => `${size} bytes`,
          previewChars: VERIFICATION_PREVIEW_CHARS,
          direction: "tail",
        }),
        "Exit code 0",
      ].join("\n"),
  };
}
