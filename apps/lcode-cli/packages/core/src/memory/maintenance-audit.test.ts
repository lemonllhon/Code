import assert from "node:assert/strict";
import test from "node:test";
import type { MemoryEffectTurn, ProjectMemoryPort } from "@lcode/contracts";
import { auditMaintenance } from "./maintenance-audit.js";
import { formatMaintenanceAudit, formatMaintenancePreflight } from "./maintenance-receipts.js";
import { summarizeRecall } from "./maintenance-recall-summary.js";
import type { MemoryInventory } from "./explicit-context.js";

const paragraph = "Keep this specific fact and its evidence in the new location.";
const note = (type: string, body: string) =>
  "---\ndescription: fixture\nmetadata:\n  type: " + type + "\n---\n" + body;
function fixture(files: Record<string, string>) {
  const inventory: MemoryInventory = {
    status: "present",
    entries: Object.entries(files).map(([fileName, body]) => ({
      fileName,
      kind: "file",
      sizeBytes: Buffer.byteLength(body),
    })),
  };
  const seen: string[] = [];
  const readPage: NonNullable<ProjectMemoryPort["readContentPage"]> = async ({ fileName }) => {
    seen.push(fileName);
    const content = files[fileName]!;
    const bytesRead = Buffer.byteLength(content);
    return { hash: "digest", offset: 0, bytesRead, sizeBytes: bytesRead, content };
  };
  return {
    inventory,
    rootDir: "fixture",
    readPage,
    seen,
    signal: new AbortController().signal,
    muted: new Set(["muted.md"]),
  };
}

test("audit checks index paths and groups same-type overlaps without reading muted or unsafe files", async () => {
  const input = fixture({
    "MEMORY.md":
      "[A](a.md) [A again](./a.md#anchor) [dead](lost.md) [x](../bad.md) [link](https://example.org)",
    "a.md": note("project", paragraph),
    "b.md": note("project", paragraph + "\n\nIndependent fact"),
    "c.md": note("feedback", paragraph),
    "muted.md": note("project", paragraph),
    "other.md": "Short.",
    "sub/MEMORY.md": "[A](../a.md)",
    "secret.txt": "private",
  });
  const result = await auditMaintenance(input, true);
  assert.deepEqual(result.duplicate, ["a.md"]);
  assert.deepEqual(result.broken, ["lost.md"]);
  assert.equal(result.invalid, 1);
  assert.deepEqual(result.unindexed, ["b.md", "c.md", "muted.md", "other.md"]);
  assert.deepEqual(result.overlapCandidates, [["a.md", "b.md"]]);
  assert.deepEqual(result.missingMetadata, ["other.md"]);
  assert.equal(input.seen.includes("sub/MEMORY.md"), false);
  assert.ok(!input.seen.includes("muted.md") && !input.seen.includes("secret.txt"));
  const receipt = formatMaintenanceAudit(false, result, result, []);
  assert.match(receipt, /已核验变更 0/);
  assert.match(receipt, /失效 1/);
  assert.doesNotMatch(receipt, /bad.md|example.org/);
});
test("missing, unreadable, oversize and cancelled inspections never imply an intact index", async () => {
  const input = fixture({ "a.md": "same", "b.md": "same", "c.md": "x".repeat(70000) });
  const before = await auditMaintenance(input, true);
  assert.equal(before.index, "missing");
  assert.deepEqual(before.overlapCandidates, [["a.md", "b.md"]]);
  assert.equal(before.unchecked, 1);
  const broken = fixture({ "MEMORY.md": "[x](%ab)", "a.md": "text" });
  const after = await auditMaintenance(broken, false);
  assert.equal(after.index, "unverified");
  assert.deepEqual(after.unindexed, []);
  assert.deepEqual(broken.seen, ["MEMORY.md"]);
  assert.match(formatMaintenanceAudit(true, before, after, []), /unverified/);
  const truncated = fixture({ "MEMORY.md": "x".repeat(70000) });
  assert.equal((await auditMaintenance(truncated, false)).index, "unverified");
  await assert.rejects(auditMaintenance({ ...input, signal: AbortSignal.abort() }, true), {
    name: "AbortError",
  });
});

const scope = {
  rootDir: "root",
  sessionId: "session",
  workspaceKey: "key",
  sourceMessageIds: new Set(["a", "c"]),
  muted: new Set(["muted.md"]),
  enabled: true,
  signal: new AbortController().signal,
};
function turn(id: string): MemoryEffectTurn {
  return {
    schemaVersion: 1,
    workspaceKey: "key",
    sessionId: "session",
    sourceMessageId: id,
    turnId: id,
    status: "completed",
    verification: "unknown",
    observedAt: 1,
    entries: ["a.md", "b.md", "muted.md"].map((fileName) => ({
      fileName,
      sourceHash: null,
      metadataMatchCount: 0,
      matchedTermCount: 1,
      injectedCharacters: 8,
    })),
  };
}
test("only active-branch injections count; optional observation does not block maintenance", async () => {
  const read = async () => [
    turn("a"),
    turn("b"),
    turn("c"),
    { ...turn("a"), workspaceKey: "other" },
    { ...turn("a"), sessionId: "other" },
    { ...turn("a"), sourceMessageId: undefined },
  ];
  const result = await summarizeRecall(scope, read);
  const audit = await auditMaintenance(fixture({ "a.md": "legacy" }), true);
  const history = formatMaintenancePreflight(false, audit, result);
  assert.match(history, /共同召回 2 轮/);
  assert.match(history, /文件头待补全 1.*a\.md/);
  assert.doesNotMatch(history, /muted\.md/);
  const twice = { fileName: "a.md", action: "write" as const };
  assert.match(formatMaintenanceAudit(true, audit, audit, [twice, twice]), /Wrote .* × 2/);
  assert.deepEqual(result, {
    status: "observed",
    turns: 2,
    entries: 4,
    characters: 32,
    top: [
      { fileName: "a.md", count: 2, characters: 16 },
      { fileName: "b.md", count: 2, characters: 16 },
    ],
    pairs: [{ files: ["a.md", "b.md"], count: 2 }],
  });
  assert.equal((await summarizeRecall({ ...scope, enabled: false }, read)).status, "disabled");
  assert.equal((await summarizeRecall(scope, async () => [])).status, "empty");
  assert.equal(
    (
      await summarizeRecall(scope, async () => {
        throw new Error("private");
      })
    ).status,
    "unavailable",
  );
  await assert.rejects(summarizeRecall({ ...scope, signal: AbortSignal.abort() }, read), {
    name: "AbortError",
  });
});
