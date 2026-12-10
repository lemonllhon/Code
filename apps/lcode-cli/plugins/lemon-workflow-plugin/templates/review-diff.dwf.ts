/* lcode-workflow
description: Parallel read-only code review of changed files with independent finding confirmation and a published Markdown report.
whenToUse: Reviewing working-tree diffs, recent commits, or a branch against a base ref with independent verification of every reported issue.
args:
  baseRef:
    type: string
    description: Git base ref to diff against (defaults to working tree vs HEAD; falls back to HEAD^ when working tree is clean).
    default: ""
  focus:
    type: string
    description: Optional review focus areas (e.g. concurrency, security, protocol compatibility).
    default: "correctness, edge cases, concurrency, security, and maintainability"
  maxFiles:
    type: number
    description: Maximum number of changed files to fan out reviewers over.
    default: 12
*/

interface ReviewFinding {
  file: string;
  line: number;
  severity: "high" | "medium" | "low";
  title: string;
  evidence: string;
  suggestion: string;
}

interface FileReviewResult {
  file: string;
  findings: ReviewFinding[];
  notes: string;
}

interface ConfirmResult {
  confirmed: boolean;
  reason: string;
  finding: ReviewFinding;
}

const requestedBase = typeof args.baseRef === "string" ? args.baseRef.trim() : "";
const focus =
  typeof args.focus === "string" && args.focus.trim().length > 0
    ? args.focus.trim()
    : "correctness, edge cases, concurrency, security, and maintainability";
const maxFiles =
  typeof args.maxFiles === "number" && Number.isFinite(args.maxFiles) && args.maxFiles >= 1
    ? Math.min(24, Math.floor(args.maxFiles))
    : 12;

let effectiveBase: string | undefined = requestedBase.length > 0 ? requestedBase : undefined;
let changedFiles: string[] = [];

if (effectiveBase !== undefined) {
  changedFiles = await git.changedFiles(effectiveBase);
} else {
  changedFiles = await git.changedFiles();
  if (changedFiles.length === 0) {
    const commits = await git.log(2);
    if (commits.length >= 2) {
      effectiveBase = "HEAD^";
      changedFiles = await git.changedFiles("HEAD^");
      log("Working tree is clean; switched review baseline to latest commit (HEAD^).");
    }
  }
}

if (changedFiles.length === 0) {
  return {
    baseline: effectiveBase ?? "HEAD",
    reviewedFiles: 0,
    confirmedFindings: 0,
    note: "No changed files found for the selected baseline; review skipped.",
  };
}

const targetFiles = changedFiles.slice(0, maxFiles);
const status = effectiveBase === undefined ? await git.status() : undefined;
const untrackedSet = new Set(status?.untracked ?? []);
const baselineLabel = effectiveBase ?? "HEAD";

phase("Review changed files in parallel");
log(`Reviewing ${targetFiles.length} file(s) against ${baselineLabel}.`);

const reviews = await Promise.all(
  targetFiles.map(async (filePath, index) => {
    let patchOrContent = "";
    try {
      patchOrContent = untrackedSet.has(filePath)
        ? await files.read(filePath)
        : await git.diff(effectiveBase, filePath);
    } catch {
      patchOrContent = "(diff unavailable; read the file directly)";
    }

    const reviewer = agent(`reviewer-${index + 1}`, {
      profile: "Explore",
      readOnly: true,
      role: "review",
      system: `Review ${filePath} against baseline ${baselineLabel}. Focus on: ${focus}.`,
    });

    const result = await reviewer.ask<FileReviewResult>(
      [
        `Inspect changed file \`${filePath}\` (baseline: ${baselineLabel}).`,
        `Focus areas: ${focus}.`,
        "Only report concrete defects grounded in code you read. Cite exact line numbers.",
        "",
        "Diff / content snapshot:",
        patchOrContent.slice(0, 12000),
      ].join("\n"),
    );
    if (result.findings.length > 0) {
      report({ file: filePath, findingsCount: result.findings.length });
    }
    return result;
  }),
);

const candidateFindings: ReviewFinding[] = [];
for (const review of reviews) {
  for (const finding of review.findings) {
    candidateFindings.push(finding);
  }
}

let confirmed: ReviewFinding[] = [];
if (candidateFindings.length > 0) {
  phase("Independently verify candidate findings");
  const verifications = await Promise.all(
    candidateFindings.map((finding, index) => {
      const confirmer = agent(`confirmer-${index + 1}`, {
        profile: "Explore",
        readOnly: true,
        role: "review",
        system: "Independently verify whether a reported defect is real in the current codebase.",
      });
      return confirmer.ask<ConfirmResult>(
        [
          `Verify this reported finding in \`${finding.file}:${finding.line}\`:`,
          JSON.stringify(finding, null, 2),
          "Read the file and relevant callers directly. Set confirmed=true only if the defect is genuine.",
        ].join("\n"),
      );
    }),
  );
  confirmed = verifications.filter((item) => item.confirmed).map((item) => item.finding);
}

phase("Summarize verified review report");
const summarizer = agent("review-summarizer", {
  readOnly: true,
  role: "summarize",
  system: "Produce a crisp Markdown code review report grounded solely in verified findings.",
});

const markdownReport = await summarizer.ask<string>(
  [
    `Baseline: ${baselineLabel}`,
    `Reviewed files (${targetFiles.length}): ${targetFiles.join(", ")}`,
    `Candidate findings: ${candidateFindings.length}; Confirmed findings: ${confirmed.length}`,
    "Confirmed findings JSON:",
    JSON.stringify(confirmed, null, 2),
    "Write a concise Markdown report grouping findings by severity with `path:line` citations.",
  ].join("\n"),
);

await artifact.markdown("review-report", markdownReport, {
  title: `Code Review (${baselineLabel})`,
  description: `${confirmed.length} confirmed finding(s) across ${targetFiles.length} file(s)`,
  primary: true,
});

return {
  baseline: baselineLabel,
  reviewedFiles: targetFiles.length,
  candidateFindings: candidateFindings.length,
  confirmedFindings: confirmed.length,
  findings: confirmed,
};
