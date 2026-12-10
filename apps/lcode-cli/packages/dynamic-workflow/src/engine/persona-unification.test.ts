import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { analyzeWorkflowScript } from "../analysis/analyze.js";
import { normalizePersona } from "./engine-birth-phase.js";
import { matchImportedActor } from "./imported-cache.js";
import type { ImportedRunCache } from "./imported-cache-types.js";

test("analyzeWorkflowScript compiles extended AgentPersona (profile, readOnly, writablePaths, role)", () => {
  const script = `
interface Verdict { ok: boolean; notes: string; }
phase("Inspect and edit");
const reviewer = agent("reviewer", {
  profile: "Explore",
  readOnly: true,
  role: "review",
  system: "Check edge cases.",
});
const worker = agent("worker", {
  role: "implement",
  writablePaths: ["src/a.ts", "src/b.ts"],
});
const v = await reviewer.ask<Verdict>("Review src/a.ts");
const out = await worker.ask<string>(v.notes);
return out;
`;
  const analysis = analyzeWorkflowScript(script);
  assert.equal(analysis.ok, true, JSON.stringify(analysis.diagnostics));
  assert.equal(analysis.diagnostics.length, 0);
});

test("normalizePersona cleans extended persona fields and matchImportedActor invalidates on drift", () => {
  const normalized = normalizePersona("worker", {
    profile: "  Explore ",
    readOnly: true,
    writablePaths: [" src/a.ts ", "", "src/a.ts", "src/b.ts"],
    role: "review",
    system: "Check thoroughly",
  });
  assert.deepEqual(normalized, {
    name: "worker",
    system: "Check thoroughly",
    profile: "Explore",
    readOnly: true,
    writablePaths: ["src/a.ts", "src/b.ts"],
    role: "review",
  });

  const cache: ImportedRunCache = {
    actors: new Map([
      [
        "worker",
        {
          persona: normalized,
          transcriptSourceSessionId: "sess-prev",
          entries: [],
        },
      ],
    ]),
    world: new Map(),
  };

  assert.ok(matchImportedActor(cache, normalized), "identical persona reuses imported actor");
  assert.equal(
    matchImportedActor(cache, { ...normalized, readOnly: false }),
    undefined,
    "changing readOnly invalidates imported actor cache",
  );
  assert.equal(
    matchImportedActor(cache, { ...normalized, role: "implement" }),
    undefined,
    "changing role invalidates imported actor cache",
  );
  assert.equal(
    matchImportedActor(cache, { ...normalized, writablePaths: ["src/c.ts"] }),
    undefined,
    "changing writablePaths invalidates imported actor cache",
  );
  assert.equal(
    matchImportedActor(cache, { ...normalized, profile: "general-purpose" }),
    undefined,
    "changing profile invalidates imported actor cache",
  );
});

test("all lemon-workflow-plugin parameterized templates compile cleanly with zero diagnostics", () => {
  const templatesDir = resolve(import.meta.dirname, "../../../../plugins/lemon-workflow-plugin/templates");
  const templates = [
    "review-diff.dwf.ts",
    "plan-implement-verify.dwf.ts",
    "deep-investigate.dwf.ts",
  ];

  for (const fileName of templates) {
    const raw = readFileSync(resolve(templatesDir, fileName), "utf8");
    const endMarkerIndex = raw.indexOf("\n*/\n");
    assert.ok(endMarkerIndex > 0, `${fileName} must start with lcode-workflow frontmatter block`);
    const scriptBody = raw.slice(endMarkerIndex + "\n*/\n".length);
    const analysis = analyzeWorkflowScript(scriptBody);
    assert.equal(
      analysis.ok,
      true,
      `${fileName} failed compilation: ${JSON.stringify(analysis.diagnostics)}`,
    );
    assert.equal(analysis.diagnostics.length, 0, `${fileName} must have zero diagnostics`);
  }
});
