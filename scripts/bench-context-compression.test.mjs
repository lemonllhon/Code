import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";

test("offline budget matrix retains exact protected facts and resolves every archived fixture result", async () => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "scripts/bench-context-compression.mjs"],
    { cwd: resolve(import.meta.dirname, ".."), windowsHide: true },
  );
  const report = JSON.parse(stdout);
  assert.deepEqual(
    report.rows.map((row) => row.workingContextTokens),
    [128_000, 192_000, 256_000],
  );
  for (const row of report.rows) {
    assert.equal(row.exactProtectedFacts, row.protectedFacts);
    assert.ok(row.archivedResults > 0);
    assert.equal(row.exactArchiveReferences, row.archivedResults);
    assert.equal(row.recentResultsIntact, true);
    assert.equal(row.capacitySafeFirstSend, true);
    assert.ok(row.activeBytes < row.inputBytes);
  }
  assert.match(report.limitations, /No model summary/);
});
