import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkArchitecture, formatReport } from "./index.mjs";

test("unmanaged UI enforces service boundaries without applying managed module budgets", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "lcode-architecture-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const modules = ["ui", "services"].map((id) => ({ id, roots: [`packages/${id}/src`] }));
  await writeFile(
    path.join(cwd, "architecture-policy.yaml"),
    JSON.stringify({
      version: 1,
      modules,
      global: { managedOnly: true, maxFileLines: 1 },
    }),
  );
  for (const m of modules) await mkdir(path.join(cwd, m.roots[0]), { recursive: true });
  await writeFile(path.join(cwd, "packages/services/src/private.ts"), "export const value = 1;");
  await writeFile(
    path.join(cwd, "packages/ui/src/screen.ts"),
    [
      'import type { IServiceAccessor } from "@lcode/services";',
      'import "@lcode/services/node";',
      'export { value } from "../../services/src/private.js";',
      'const load = () => import("@lcode/services/src/private");',
    ].join("\n"),
  );
  const result = await checkArchitecture({ cwd });
  assert.deepEqual(
    result.newViolations.map((entry) => entry.rule),
    Array(3).fill("ui-implementation-import"),
  );
  assert.match(formatReport(result), /managed modules: 0\/2/);
});

test("legacy source budgets reject new or growing debt and a missing public entrypoint", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "lcode-legacy-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(path.join(cwd, "src"));
  await writeFile(
    path.join(cwd, "architecture-policy.yaml"),
    JSON.stringify({
      version: 1,
      modules: [
        { id: "legacy", managed: false, roots: ["src"], publicEntrypoints: ["src/missing.ts"] },
      ],
      global: { managedOnly: true, maxFileLines: 2, legacyFileLimits: "limits.json" },
    }),
  );
  await writeFile(path.join(cwd, "limits.json"), JSON.stringify({ "src/old.ts": 3 }));
  for (const file of ["old.ts", "new.ts", "new.test.ts"])
    await writeFile(path.join(cwd, "src", file), "one\ntwo\nthree");
  const rules = async () =>
    (await checkArchitecture({ cwd })).newViolations
      .map((v) => [v.rule, path.basename(v.file)])
      .sort();
  assert.deepEqual(await rules(), [
    ["max-file-lines", "new.ts"],
    ["missing-public-entrypoint", "missing.ts"],
  ]);
  await writeFile(path.join(cwd, "src/old.ts"), "one\ntwo\nthree\nfour");
  assert.ok((await rules()).some(([rule, file]) => rule === "max-file-lines" && file === "old.ts"));
});
