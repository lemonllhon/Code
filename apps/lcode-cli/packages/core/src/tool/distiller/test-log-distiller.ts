import { stripAnsiAndSpinnerNoise, truncateUtf8AndCloseCodeFences } from "./ansi-clean.js";
import { foldBuildAndPackageProgressLines } from "./build-log-distiller.js";
import { foldGeneratedGitDiffSections } from "./git-diff-distiller.js";

const PASSING_TEST_LINE_PATTERNS: readonly RegExp[] = [
  /^\s*[✓✔]\s+\S/u,
  /^\s*PASS\s+\S/u,
  /^\s*test\s+\S.*\.\.\.\s+ok\s*$/u,
  /^\s*---\s*PASS:\s+\S/u,
  /^ok\s+\S+\s+\(?[0-9.]+m?s\)?/u,
  /^\s*\S+::\S+\s+PASSED(?:\s+\[\s*\d+%\])?\s*$/u,
];

const NEVER_COLLAPSE_LINE_RE =
  /\b(?:FAIL|FAILED|ERROR|ERR!| AssertionError|TypeError|ReferenceError|SyntaxError|panic|panicked|not ok)\b|error\[E\d+\]|TS\d{4,5}:|^\s*[✕×✘]\s+/iu;

function isCollapsiblePassingLine(line: string): boolean {
  if (!line || line.length > 300) return false;
  if (NEVER_COLLAPSE_LINE_RE.test(line)) return false;
  return PASSING_TEST_LINE_PATTERNS.some((re) => re.test(line));
}

export interface DistillCommandOutputOptions {
  minBytesToFoldPassingTests?: number;
  minContiguousPassingRun?: number;
  maxBytes?: number;
  /** Preserve trailing error/stack context alongside head when truncating failed command output. */
  preserveTail?: boolean;
}

export interface DistillCommandOutputResult {
  text: string;
  distilled: boolean;
  collapsedLines: number;
  truncated: boolean;
}

export function distillCommandOutput(
  rawText: string,
  options: DistillCommandOutputOptions = {},
): DistillCommandOutputResult {
  if (!rawText) {
    return { text: "", distilled: false, collapsedLines: 0, truncated: false };
  }

  const cleaned = stripAnsiAndSpinnerNoise(rawText);
  let distilled = cleaned !== rawText;
  let collapsedLines = 0;

  const minBytes = options.minBytesToFoldPassingTests ?? 4_096;
  const minRun = options.minContiguousPassingRun ?? 8;

  let working = cleaned;
  if (Buffer.byteLength(cleaned, "utf8") >= minBytes) {
    const diffFolded = foldGeneratedGitDiffSections(working);
    if (diffFolded.distilled) {
      working = diffFolded.text;
      collapsedLines += diffFolded.collapsedLines;
      distilled = true;
    }

    const buildFolded = foldBuildAndPackageProgressLines(working);
    if (buildFolded.distilled) {
      working = buildFolded.text;
      collapsedLines += buildFolded.collapsedLines;
      distilled = true;
    }

    const lines = working.split("\n");
    const out: string[] = [];
    let runBuffer: string[] = [];
    let testLinesCollapsed = 0;

    const flushRun = () => {
      if (runBuffer.length === 0) return;
      if (runBuffer.length >= minRun) {
        out.push(runBuffer[0]!);
        const hidden = runBuffer.length - 2;
        out.push(`  ... [distilled: collapsed ${hidden} passing test lines] ...`);
        out.push(runBuffer[runBuffer.length - 1]!);
        testLinesCollapsed += hidden;
        distilled = true;
      } else {
        out.push(...runBuffer);
      }
      runBuffer = [];
    };

    for (const line of lines) {
      if (isCollapsiblePassingLine(line)) {
        runBuffer.push(line);
      } else {
        flushRun();
        out.push(line);
      }
    }
    flushRun();
    if (testLinesCollapsed > 0) {
      collapsedLines += testLinesCollapsed;
      working = out.join("\n");
    }
  }

  if (options.maxBytes !== undefined) {
    const sliced = truncateUtf8AndCloseCodeFences(working, options.maxBytes, {
      preserveTail: options.preserveTail,
    });
    return {
      text: sliced.text,
      distilled: distilled || sliced.truncated,
      collapsedLines,
      truncated: sliced.truncated,
    };
  }

  return {
    text: working,
    distilled,
    collapsedLines,
    truncated: false,
  };
}
