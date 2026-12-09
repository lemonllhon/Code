const DIAGNOSTIC_OR_ERROR_LINE_RE =
  /\b(?:FAIL|FAILED|ERROR|ERR!|WARN|WARNING|AssertionError|TypeError|ReferenceError|SyntaxError|panic|panicked|not ok)\b|(?:^|\s)(?:error|warning|note|help)(?:\[[A-Za-z0-9_.-]+\])?:|TS\d{4,5}:|^\s*[✕×✘]\s+/iu;

const TURBO_CACHE_HIT_HEADER_RE =
  /^([A-Za-z0-9@_./#-]+:[A-Za-z0-9_:-]+):\s+cache hit,\s+replaying logs\s+([0-9a-fA-F]+)\s*$/u;

const COMPILER_PROGRESS_PATTERNS: readonly RegExp[] = [
  /^\s*(?:Compiling|Checking|Downloading|Downloaded|Locking|Fresh|Updating|Packaging|Archiving)\s+[A-Za-z0-9_.-]+(?:\s+v\d+\.\d+\.\d+\S*)?(?:\s+\([^)]*\))?\s*$/u,
  /^\s*\[\s*\d+(?:%\s*|\s*\/\s*\d+\s*)\]\s+(?:Building|Linking|Built target|Compiling|Generating|Scanning dependencies)\b.*$/u,
];

const PACKAGE_MANAGER_PROGRESS_PATTERNS: readonly RegExp[] = [
  /^\s*(?:Progress:\s+resolved\s+\d+|Packages:\s+\+\d+|\+{6,})\b.*$/u,
  /^\s*(?:npm\s+(?:http|timing)\s+fetch\b|➤\s+YN0000:\s+│\s+.*resolution\b).*$/u,
];

export interface BuildLogFoldResult {
  text: string;
  distilled: boolean;
  collapsedLines: number;
}

function isDiagnosticLine(line: string): boolean {
  return DIAGNOSTIC_OR_ERROR_LINE_RE.test(line);
}

function isCompilerProgressLine(line: string): boolean {
  if (!line || line.length > 300 || isDiagnosticLine(line)) return false;
  return COMPILER_PROGRESS_PATTERNS.some((re) => re.test(line));
}

function isPackageProgressLine(line: string): boolean {
  if (!line || line.length > 300 || isDiagnosticLine(line)) return false;
  return PACKAGE_MANAGER_PROGRESS_PATTERNS.some((re) => re.test(line));
}

export function foldTurboCachedReplayBlocks(text: string, minReplayLines = 3): BuildLogFoldResult {
  const lines = text.split("\n");
  const out: string[] = [];
  let collapsedLines = 0;
  let index = 0;

  while (index < lines.length) {
    const line = lines[index]!;
    const match = TURBO_CACHE_HIT_HEADER_RE.exec(line);
    if (!match) {
      out.push(line);
      index += 1;
      continue;
    }

    const taskPrefix = match[1]!;
    const cacheHash = match[2]!;
    const linePrefix = `${taskPrefix}: `;
    const replayBody: string[] = [];
    let cursor = index + 1;
    let hasDiagnostic = false;

    while (cursor < lines.length) {
      const nextLine = lines[cursor]!;
      if (!nextLine.startsWith(linePrefix) || TURBO_CACHE_HIT_HEADER_RE.test(nextLine)) {
        break;
      }
      if (isDiagnosticLine(nextLine)) {
        hasDiagnostic = true;
      }
      replayBody.push(nextLine);
      cursor += 1;
    }

    if (!hasDiagnostic && replayBody.length >= minReplayLines) {
      out.push(
        `${taskPrefix}: cache hit, replaying logs ${cacheHash} [distilled: ${replayBody.length} cached replay lines]`,
      );
      collapsedLines += replayBody.length;
      index = cursor;
    } else {
      out.push(line, ...replayBody);
      index = cursor;
    }
  }

  return {
    text: collapsedLines > 0 ? out.join("\n") : text,
    distilled: collapsedLines > 0,
    collapsedLines,
  };
}

export function foldBuildAndPackageProgressLines(
  text: string,
  minCompilerRun = 6,
  minPackageRun = 4,
): BuildLogFoldResult {
  const turboFolded = foldTurboCachedReplayBlocks(text);
  const lines = turboFolded.text.split("\n");
  const out: string[] = [];
  let collapsedLines = turboFolded.collapsedLines;

  let runKind: "compiler" | "package" | null = null;
  let runBuffer: string[] = [];

  const flush = () => {
    if (!runKind || runBuffer.length === 0) return;
    const threshold = runKind === "compiler" ? minCompilerRun : minPackageRun;
    const label = runKind === "compiler" ? "build progress" : "package progress";
    if (runBuffer.length >= threshold) {
      const hidden = runBuffer.length - 2;
      out.push(runBuffer[0]!);
      out.push(`  ... [distilled: collapsed ${hidden} ${label} lines] ...`);
      out.push(runBuffer[runBuffer.length - 1]!);
      collapsedLines += hidden;
    } else {
      out.push(...runBuffer);
    }
    runBuffer = [];
    runKind = null;
  };

  for (const line of lines) {
    const nextKind: "compiler" | "package" | null = isCompilerProgressLine(line)
      ? "compiler"
      : isPackageProgressLine(line)
        ? "package"
        : null;
    if (nextKind && nextKind === runKind) {
      runBuffer.push(line);
    } else {
      flush();
      if (nextKind) {
        runKind = nextKind;
        runBuffer.push(line);
      } else {
        out.push(line);
      }
    }
  }
  flush();

  const distilled = collapsedLines > 0;
  return {
    text: distilled ? out.join("\n") : text,
    distilled,
    collapsedLines,
  };
}
