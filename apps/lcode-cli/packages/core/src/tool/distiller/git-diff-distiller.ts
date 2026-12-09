const GENERATED_LOCKFILE_BASENAMES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "poetry.lock",
  "uv.lock",
  "pipfile.lock",
  "pdm.lock",
  "composer.lock",
  "gemfile.lock",
  "go.sum",
  "flake.lock",
  "mix.lock",
  "pubspec.lock",
  "packages.lock.json",
]);

const GENERATED_DIFF_SUFFIXES = [
  ".min.js",
  ".min.mjs",
  ".min.cjs",
  ".min.css",
  ".bundle.js",
  ".chunk.js",
  ".js.map",
  ".cjs.map",
  ".mjs.map",
  ".css.map",
  ".d.ts.map",
  ".tsbuildinfo",
  ".snap",
] as const;

const MIN_GENERATED_SECTION_LINES = 12;
const DIFF_HEADER_RE = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?\s*$/u;

export function isGeneratedOrLockfileDiffPath(rawPath: string): boolean {
  const normalized = rawPath.replace(/\\/gu, "/").trim().toLowerCase();
  if (!normalized) return false;
  const slashIdx = normalized.lastIndexOf("/");
  const base = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;
  if (GENERATED_LOCKFILE_BASENAMES.has(base)) return true;
  return GENERATED_DIFF_SUFFIXES.some((suffix) => base.endsWith(suffix));
}

export function foldGeneratedGitDiffSections(text: string): {
  text: string;
  distilled: boolean;
  collapsedLines: number;
} {
  if (!text.includes("diff --git ")) {
    return { text, distilled: false, collapsedLines: 0 };
  }

  const lines = text.split("\n");
  const out: string[] = [];
  let collapsedLines = 0;
  let distilled = false;

  let currentHeader: string | undefined;
  let currentPath = "";
  let currentIsGenerated = false;
  let sectionBody: string[] = [];

  const flushSection = () => {
    if (currentHeader === undefined) return;
    out.push(currentHeader);
    if (currentIsGenerated && sectionBody.length >= MIN_GENERATED_SECTION_LINES) {
      let added = 0;
      let removed = 0;
      for (const bodyLine of sectionBody) {
        if (bodyLine.startsWith("+") && !bodyLine.startsWith("+++ ")) added += 1;
        else if (bodyLine.startsWith("-") && !bodyLine.startsWith("--- ")) removed += 1;
      }
      out.push(
        `  ... [distilled generated/lockfile diff (${currentPath}): +${added}/-${removed} lines (${sectionBody.length} raw lines omitted)] ...`,
      );
      collapsedLines += sectionBody.length - 1;
      distilled = true;
    } else {
      out.push(...sectionBody);
    }
    currentHeader = undefined;
    currentPath = "";
    currentIsGenerated = false;
    sectionBody = [];
  };

  for (const line of lines) {
    const match = DIFF_HEADER_RE.exec(line);
    if (match) {
      flushSection();
      currentHeader = line;
      currentPath = match[2] ?? match[1] ?? "";
      currentIsGenerated = isGeneratedOrLockfileDiffPath(currentPath);
      continue;
    }
    if (currentHeader !== undefined) {
      sectionBody.push(line);
    } else {
      out.push(line);
    }
  }
  flushSection();

  return distilled
    ? { text: out.join("\n"), distilled: true, collapsedLines }
    : { text, distilled: false, collapsedLines: 0 };
}
