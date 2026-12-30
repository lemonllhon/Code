/* lcode-workflow
description: Read-only planning into disjoint writablePaths slices, parallel scoped implementation, deterministic verification, and independent review.
whenToUse: Multi-module feature implementation or refactoring where parallel workers can own disjoint files/directories safely.
args:
  goal:
    type: string
    required: true
    description: Clear engineering objective to plan, implement, and verify.
  workKind:
    type: string
    description: Choose bug, refactor, feature or general. Investigation alone uses deep-investigate.
    default: "general"
  maxWorkers:
    type: number
    description: Maximum number of parallel implementation slices.
    default: 3
  verifyPreset:
    type: string
    description: Optional deterministic check preset ("none", "pnpm-typecheck", "pnpm-test", "npm-test").
    default: "none"
*/

interface WorkSlice {
  id: string;
  title: string;
  writablePaths: string[];
  instructions: string;
}

interface ImplementationPlan {
  overview: string;
  slices: WorkSlice[];
}

interface SliceOutcome {
  id: string;
  changedFiles: string[];
  summary: string;
  checksRun: string[];
  blockers: string[];
}

interface VerificationVerdict {
  passed: boolean;
  issues: string[];
  summary: string;
}

const goal = String(args.goal ?? "").trim();
const kind=args.workKind;
const playbook = kind==="bug"
 ? "Reproduce the failure before editing and rerun the same minimal regression after the fix. Preserve both outcomes. If two attempts based on one assumption fail, test that assumption directly before another edit."
 : kind==="refactor"
 ? "Capture observable behavior and edge cases before editing. Run identical characterization checks afterward and identify any behavior change."
 : kind==="feature"
 ? "Specify the user-visible outcome, a negative case and a real entry point. Exercise those scenarios and retain observable evidence."
 : "Define the smallest independently verifiable outcome per slice. Identify dependencies before parallel work.";
const maxWorkers =
  typeof args.maxWorkers === "number" && Number.isFinite(args.maxWorkers) && args.maxWorkers >= 1
    ? Math.min(6, Math.floor(args.maxWorkers))
    : 3;
const verifyPreset = typeof args.verifyPreset === "string" ? args.verifyPreset.trim() : "none";

phase("Explore codebase and split disjoint work slices");
const planner = agent("planner", {
  profile: "Explore",
  readOnly: true,
  role: "plan",
  system: "Inspect the codebase and design minimal, disjoint implementation slices.",
});

const plan = await planner.ask<ImplementationPlan>(
  [
    `Goal: ${goal}`,
    playbook,
    `Split the work into at most ${maxWorkers} implementation slice(s).`,
    "CRITICAL: Every slice MUST declare non-empty, pairwise-disjoint `writablePaths` (files or directories) so parallel implementers never collide.",
    "Keep the design minimal: reuse existing helpers and single state owners.",
  ].join("\n"),
);

// 先校验全部写域。空范围到达 actor 时会被归一化为无限制，超限截断也会丢失分工。
function relativePath(raw: string): string {
  const path = raw.trim().replace(/\\/g, "/");
  if (path.startsWith("/") || /[:\u0000-\u001f]/.test(path)) return "";
  const parts = path.split("/").filter((part) => part && part !== ".");
  if (parts.some((part) => part === ".." || /[. ]$/.test(part))) return "";
  return parts.join("/");
}

function containsPath(parent: string, path: string): boolean {
  return path === parent || path.startsWith(parent + "/");
}

const issues: string[] = [];
const blockers: string[] = [];
const slices = plan.slices.map((slice) => ({
  ...slice,
  id: slice.id.trim(),
  writablePaths: slice.writablePaths.map(relativePath),
}));
const planned = slices.map((slice, index) => slice.id || "(missing ID at #" + (index + 1) + ")");
if (slices.length === 0 || slices.length > maxWorkers) {
  issues.push("Expected 1 to " + maxWorkers + " work slices. Received " + slices.length + ".");
}
const ids = new Set<string>();
const scopes: string[] = [];
for (const slice of slices) {
  if (!slice.id || ids.has(slice.id)) issues.push("Missing or duplicate slice ID " + slice.id);
  ids.add(slice.id);
  if (!slice.instructions.trim()) issues.push(slice.id + " has no instructions");
  if (!slice.writablePaths.length || slice.writablePaths.includes("")) {
    issues.push(slice.id + " needs explicit workspace-relative writable paths");
  }
  for (const path of slice.writablePaths) {
    if (!path) continue;
    const key = path.toLowerCase();
    const overlap = scopes.find((other) => containsPath(other, key) || containsPath(key, other));
    if (overlap) issues.push("Overlapping writable paths " + path + " and " + overlap);
    scopes.push(key);
  }
}

interface Verification {
  preset: string;
  status: "passed" | "failed" | "not-run" | "unknown";
  exitCode: number | null;
  reason: string;
}

let verification: Verification = {
  preset: verifyPreset,
  status: "not-run",
  exitCode: null,
  reason: "Invalid plan. Replan before implementation.",
};
const completed: string[] = [];
const missing: string[] = [];
let receipts: (SliceOutcome | null)[] = [];
let review: VerificationVerdict | null = null;
if (issues.length) {
  missing.push(...planned);
} else {
  phase("Implement slices in parallel with write-scope isolation");
  receipts = await Promise.all(
    slices.map(async (slice, index) => {
      const worker = agent("implementer-" + (index + 1), {
        role: "implement",
        writablePaths: slice.writablePaths,
        system:
          "Own slice " + slice.title + ". Modify ONLY files inside your assigned writablePaths.",
      });
      let outcome: SliceOutcome;
      try {
        outcome = await worker.ask<SliceOutcome>(
          [
            "Overall goal: " + goal,
            playbook,
            "Report evidence in your summary and missing required checks as blockers. Never claim an unrun check.",
            "Slice (" + slice.id + "): " + slice.title,
            "Assigned writablePaths: " + slice.writablePaths.join(", "),
            "Instructions:\n" + slice.instructions,
            "Return the exact slice ID, workspace-relative changed files, checks run and outstanding blockers. Explain no changes in the summary.",
          ].join("\n"),
        );
      } catch {
        report({ sliceId: slice.id, missingReceipt: true });
        return null;
      }
      report({
        sliceId: slice.id,
        returnedId: outcome.id,
        changedFiles: outcome.changedFiles,
        blockers: outcome.blockers,
      });
      return outcome;
    }),
  );

  // Promise.all 保留派发顺序。按原任务核对回执，防止错位或重复 ID 冒领另一份分工。
  const reported = new Set<string>();
  for (const [index, slice] of slices.entries()) {
    const outcome = receipts[index];
    if (!outcome) {
      missing.push(slice.id);
      issues.push(slice.id + " did not return a receipt. See the worker error.");
      continue;
    }
    const before = issues.length;
    if (outcome.id !== slice.id) issues.push(slice.id + " returned ID " + outcome.id);
    if (!outcome.summary.trim()) issues.push(slice.id + " returned an empty summary");
    for (const file of outcome.changedFiles) {
      const key = relativePath(file).toLowerCase();
      if (!key || !slice.writablePaths.some((path) => containsPath(path.toLowerCase(), key))) {
        issues.push(slice.id + " reported an out-of-scope file " + file);
      }
      if (reported.has(key)) issues.push(slice.id + " repeated changed file " + file);
      reported.add(key);
    }
    for (const blocker of outcome.blockers) {
      blockers.push(slice.id + " — " + (blocker.trim() || "Unspecified blocker"));
    }
    if (before === issues.length && !outcome.blockers.length) completed.push(slice.id);
    else missing.push(slice.id);
  }
}

const outcomes = receipts.filter((item): item is SliceOutcome => item !== null);
if (receipts.length !== outcomes.length) {
  verification.reason = "Missing worker receipts.";
} else if (outcomes.length) {
  phase("Verify implementation and run independent review");
  let commandOutput = "";
  try {
    let result: WorldRunResult | undefined;
    if (verifyPreset === "pnpm-typecheck") result = await world.run("pnpm", ["typecheck"]);
    else if (verifyPreset === "pnpm-test") result = await world.run("pnpm", ["test"]);
    else if (verifyPreset === "npm-test") result = await world.run("npm", ["test"]);
    if (!result) {
      verification.reason =
        verifyPreset === "none" ? "No check selected." : "Unknown check preset.";
    } else {
      // 旧接口兼容性回填的零值不是退出证据，复核者的意见也不能覆盖真实非零退出。
      const observed =
        result.exitCodeKnown === true ||
        (result.exitCodeKnown === undefined && result.exitCode !== 0);
      const code = observed && Number.isInteger(result.exitCode) ? result.exitCode : null;
      verification = {
        preset: verifyPreset,
        status: code === null ? "unknown" : code === 0 ? "passed" : "failed",
        exitCode: code,
        reason: code === null ? "No observed exit code." : "Exit " + code + ".",
      };
      commandOutput = result.stdout.slice(-3000) + "\n" + result.stderr.slice(-3000);
    }
  } catch {
    verification = {
      preset: verifyPreset,
      status: "unknown",
      exitCode: null,
      reason: "Check did not finish. See the workflow command error.",
    };
  }

  const reviewer = agent("final-reviewer", {
    profile: "Explore",
    readOnly: true,
    role: "review",
    system:
      "Review the combined changes and verification output for regressions or incomplete work.",
  });
  review = await reviewer.ask<VerificationVerdict>(
    [
      "Goal: " + goal,
      playbook,
      "Plan and reported outcomes:",
      JSON.stringify({ slices, outcomes, issues, blockers }),
      "Selected check:",
      JSON.stringify(verification),
      commandOutput,
      "Inspect the modified files independently. Judge implementation quality and list unresolved issues.",
    ].join("\n"),
  );
  if (!review.passed) issues.push("Independent review rejected the implementation.");
  if (!review.summary.trim()) issues.push("Independent review returned an empty summary.");
  issues.push(...review.issues);
}

const coverage = { planned, completed, missing };
const status =
  issues.length || blockers.length || missing.length || verification.status === "failed"
    ? "failed"
    : verification.status === "passed" && review?.passed
      ? "passed"
      : "unverified";
const summary = [
  "Delivery " + status.toUpperCase() + ".",
  "Slices " + completed.length + "/" + planned.length + ".",
  "Check " + verification.preset + " " + verification.status + ". " + verification.reason,
  "Review " + (review ? (review.passed ? "accepted" : "rejected") : "not run") + ".",
  "Blockers " + blockers.length + ". Issues " + issues.length + ".",
].join(" ");

await artifact.markdown(
  "delivery-summary",
  [
    "# Delivery Summary",
    "",
    summary,
    "",
    "Only the selected check is covered. This report does not certify strict Goal acceptance.",
    "",
    "## Goal",
    goal,
    "",
    "## Work slices",
    ...planned.map((id, index) => {
      const item = receipts[index];
      const detail = item
        ? item.summary + " (" + (item.changedFiles.join(", ") || "no files") + ")"
        : item === null
          ? "missing receipt"
          : "not dispatched";
      return "- " + id + " — " + detail;
    }),
    ...(missing.length ? ["", "Incomplete slices — " + missing.join(", ")] : []),
    ...(blockers.length ? ["", "## Blockers", ...blockers.map((item) => "- " + item)] : []),
    ...(review ? ["", "## Independent review", review.summary] : []),
    ...(issues.length ? ["", "## Issues", ...issues.map((issue) => "- " + issue)] : []),
  ].join("\n"),
  { title: "Implementation & Verification Summary", primary: true },
);

return {
  goal,
  passed: status === "passed",
  status,
  summary,
  coverage,
  verification,
  review,
  blockers,
  issues,
  outcomes,
};
