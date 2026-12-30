/* lcode-workflow
description: Multi-angle read-only deep investigation using Explore-backed actors followed by concise evidence-grounded synthesis.
whenToUse: Root-cause debugging, cross-layer architecture audits, or answering complex questions spanning multiple subsystems.
args:
  question:
    type: string
    required: true
    description: The core investigation question or incident symptom to trace.
  focusMode:
    type: string
    description: Investigate how current code works, why a decision was made or the cause of a symptom.
    default: "cause"
  angles:
    type: json
    description: Optional array of specific angles/subsystems to investigate in parallel.
    default: ["entry points and call graph", "state ownership and concurrency", "error handling and edge cases"]
*/

interface AngleReport {
  angle: string;
  confirmedFacts: string[];
  hypotheses: string[];
  citations: string[];
  openQuestions: string[];
}

const question = String(args.question ?? "").trim();
const rawAngles = Array.isArray(args.angles) ? args.angles : [];
const focusMode = args.focusMode === "why" || args.focusMode === "how" ? args.focusMode : "cause";
const focus = focusMode === "why"
  ? "Find a dated decision record, issue or original commit and its constraints. Never infer intent from present code. Mark missing history as unknown."
  : focusMode === "how"
    ? "Show the current call chain from entry to observable output, state owner, exceptional branch and lifetime. Separate history from current mechanics."
    : "Trace the symptom to a falsifiable cause. State which observation would disprove it. Distinguish direct runtime evidence, source and untested predictions.";
const uniqueAngles = rawAngles
  .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
  .map((item) => item.trim())
  .filter((item,index,all)=>all.indexOf(item)===index);
const angles=uniqueAngles.slice(0,6);
const omittedAngles=uniqueAngles.slice(6);

const effectiveAngles =
  angles.length > 0
    ? angles
    : ["entry points and call graph", "state ownership and concurrency", "error handling and edge cases"];

phase("Investigate codebase across independent angles");
log(`Launching ${effectiveAngles.length} read-only investigator(s).`);

const angleReports = await Promise.all(
  effectiveAngles.map(async (angle, index) => {
    const investigator = agent(`investigator-${index + 1}`, {
      profile: "Explore",
      readOnly: true,
      role: "investigate",
      system: `Investigate angle "${angle}" strictly read-only and return concrete path:line citations.`,
    });
    const result = await investigator.ask<AngleReport>(
      [
        `Question: ${question}`,
        `Assigned angle: ${angle}`,
        focus,
        "Trace real callers, state owners, and runtime evidence. Clearly separate confirmed facts from unverified hypotheses.",
      ].join("\n"),
    );
    report({ angle: result.angle, facts: result.confirmedFacts.length, citations: result.citations.slice(0, 5) });
    if(result.citations.some(citation=>citation.trim().length>0)) return result;
    return {...result,hypotheses:[...result.hypotheses,...result.confirmedFacts],confirmedFacts:[]};
  }),
);

phase("Synthesize root-cause findings");
const synthesizer = agent("investigation-synthesizer", {
  readOnly: true,
  role: "summarize",
  system: "Merge independent investigation reports into a concise, high-signal root-cause brief.",
});

const brief = await synthesizer.ask<string>(
  [
    `Question: ${question}`,
    focus,
    "Angle reports JSON:",
    JSON.stringify(angleReports, null, 2),
    "Only attribute sourced facts to their cited origin. Keep conflicts, unverified hypotheses, unknowns and the smallest next check separate. Do not make changes.",
  ].join("\n"),
);

const coverage = omittedAngles.length ? "\n\nNot investigated: " + omittedAngles.join(", ") : "";
await artifact.markdown("investigation-brief", brief+coverage, {
  title: "Deep Investigation Brief",
  description: `Synthesized across ${effectiveAngles.length} investigation angle(s)`,
  primary: true,
});

return {
  question,
  anglesInvestigated: effectiveAngles.length,
  focusMode,
  reports:angleReports,
  omittedAngles,
  brief:brief+coverage,
};
