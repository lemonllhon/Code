/* lcode-workflow
description: Multi-angle read-only deep investigation using Explore-backed actors followed by concise evidence-grounded synthesis.
whenToUse: Root-cause debugging, cross-layer architecture audits, or answering complex questions spanning multiple subsystems.
args:
  question:
    type: string
    required: true
    description: The core investigation question or incident symptom to trace.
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
const angles = rawAngles
  .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
  .map((item) => item.trim())
  .slice(0, 6);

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
        "Trace real callers, state owners, and runtime evidence. Clearly separate confirmed facts from unverified hypotheses.",
      ].join("\n"),
    );
    report({ angle: result.angle, facts: result.confirmedFacts.length, citations: result.citations.slice(0, 5) });
    return result;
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
    "Angle reports JSON:",
    JSON.stringify(angleReports, null, 2),
    "Write a concise Markdown investigation brief with: Confirmed Causes (with path:line), Hypotheses/Unknowns, and Recommended Next Steps.",
  ].join("\n"),
);

await artifact.markdown("investigation-brief", brief, {
  title: "Deep Investigation Brief",
  description: `Synthesized across ${effectiveAngles.length} investigation angle(s)`,
  primary: true,
});

return {
  question,
  anglesInvestigated: effectiveAngles.length,
  brief,
};
