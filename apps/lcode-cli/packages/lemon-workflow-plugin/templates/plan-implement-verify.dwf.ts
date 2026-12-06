/* lcode-workflow
description: Read-only planning into disjoint writablePaths slices, parallel scoped implementation, deterministic verification, and independent review.
whenToUse: Multi-module feature implementation or refactoring where parallel workers can own disjoint files/directories safely.
args:
  goal:
    type: string
    required: true
    description: Clear engineering objective to plan, implement, and verify.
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
const maxWorkers =
  typeof args.maxWorkers === "number" && Number.isFinite(args.maxWorkers) && args.maxWorkers >= 1
    ? Math.min(6, Math.floor(args.maxWorkers))
    : 3;
const verifyPreset =
  typeof args.verifyPreset === "string" ? args.verifyPreset.trim() : "none";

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
    `Split the work into at most ${maxWorkers} implementation slice(s).`,
    "CRITICAL: Every slice MUST declare non-empty, pairwise-disjoint `writablePaths` (files or directories) so parallel implementers never collide.",
    "Keep the design minimal: reuse existing helpers and single state owners.",
  ].join("\n"),
);

const slices = plan.slices.slice(0, maxWorkers);
log(`Planned ${slices.length} work slice(s): ${plan.overview}`);

phase("Implement slices in parallel with write-scope isolation");
const outcomes = await Promise.all(
  slices.map(async (slice, index) => {
    const worker = agent(`implementer-${index + 1}`, {
      role: "implement",
      writablePaths: slice.writablePaths,
      system: `Own slice "${slice.title}". Modify ONLY files inside your assigned writablePaths.`,
    });
    const outcome = await worker.ask<SliceOutcome>(
      [
        `Overall goal: ${goal}`,
        `Slice (${slice.id}): ${slice.title}`,
        `Assigned writablePaths: ${slice.writablePaths.join(", ")}`,
        `Instructions:\n${slice.instructions}`,
        "Apply minimal, clean changes and report changed files, checks run, and any blockers.",
      ].join("\n"),
    );
    report({ sliceId: outcome.id, changedFiles: outcome.changedFiles, blockers: outcome.blockers });
    return outcome;
  }),
);

phase("Verify implementation and run independent review");
let commandOutput = "No preset verification command requested.";
if (verifyPreset === "pnpm-typecheck") {
  const res = await world.run("pnpm", ["typecheck"]);
  commandOutput = `pnpm typecheck exit=${res.exitCode}\n${res.stdout.slice(-3000)}\n${res.stderr.slice(-3000)}`;
} else if (verifyPreset === "pnpm-test") {
  const res = await world.run("pnpm", ["test"]);
  commandOutput = `pnpm test exit=${res.exitCode}\n${res.stdout.slice(-3000)}\n${res.stderr.slice(-3000)}`;
} else if (verifyPreset === "npm-test") {
  const res = await world.run("npm", ["test"]);
  commandOutput = `npm test exit=${res.exitCode}\n${res.stdout.slice(-3000)}\n${res.stderr.slice(-3000)}`;
}

const reviewer = agent("final-reviewer", {
  profile: "Explore",
  readOnly: true,
  role: "review",
  system: "Review the combined changes and verification output for regressions or incomplete work.",
});

const verdict = await reviewer.ask<VerificationVerdict>(
  [
    `Goal: ${goal}`,
    "Slice outcomes:",
    JSON.stringify(outcomes, null, 2),
    "Deterministic check output:",
    commandOutput,
    "Inspect the modified files and return whether the implementation satisfies the goal cleanly.",
  ].join("\n"),
);

await artifact.markdown(
  "delivery-summary",
  [
    `# Delivery Summary`,
    "",
    `- **Goal**: ${goal}`,
    `- **Verdict**: ${verdict.passed ? "PASSED" : "ISSUES FOUND"}`,
    `- **Summary**: ${verdict.summary}`,
    "",
    "## Slices",
    ...outcomes.map((item) => `- **${item.id}**: ${item.summary} (${item.changedFiles.join(", ") || "no files"})`),
    ...(verdict.issues.length > 0 ? ["", "## Issues", ...verdict.issues.map((issue) => `- ${issue}`)] : []),
  ].join("\n"),
  { title: "Implementation & Verification Summary", primary: true },
);

return {
  goal,
  passed: verdict.passed,
  summary: verdict.summary,
  issues: verdict.issues,
  outcomes,
};
