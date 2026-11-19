import assert from "node:assert/strict";
import test from "node:test";
import {
  AssistantParagraphIndex,
  ASSISTANT_PARAGRAPH_LIMITS,
  type AssistantParagraphEdit,
} from "./assistant-paragraph-index.js";

const base =
  "Prior commentary about a synthetic task should not become fresh evidence merely by appearing in several previous messages. "
    .repeat(8)
    .trim();

function restore(original: string, edits: AssistantParagraphEdit[]): string {
  let cursor = 0;
  let result = "";
  for (const edit of edits) {
    assert.equal(original.slice(edit.at, edit.at + edit.delete.length), edit.delete);
    result += original.slice(cursor, edit.at) + edit.insert;
    cursor = edit.at + edit.delete.length;
  }
  return result + original.slice(cursor);
}

test("similar prose retains every literal edit, including negations, paths, Unicode and CRLF", () => {
  for (const [before, after] of [
    ["The check did pass.", "The check did not pass."],
    ["error=E400 count=12 path=/fixture/old", "error=E409 count=13 path=/fixture/new"],
    ["中文观察：已完成 🟢\r\n保留证据。", "中文观察：未完成 🔴\r\n保留证据。"],
  ]) {
    const index = new AssistantParagraphIndex();
    const original = `${base} ${before}`;
    const changed = `${base} ${after}`;
    assert.equal(index.project(original, "1.1.1"), original);
    const folded = index.project(changed, "2.1.1");
    assert.ok(folded.length < changed.length);
    assert.match(folded, /Prior assistant paragraph #1\.1\.1/);
    const edits = JSON.parse(
      folded.slice(folded.indexOf("[", 1), folded.lastIndexOf("]")),
    ) as AssistantParagraphEdit[];
    assert.equal(restore(original, edits), changed);
    assert.equal(index.diagnostics.deltaParagraphCount, 1);
    assert.deepEqual(
      Object.values(index.diagnostics).map((v) => typeof v),
      Array(5).fill("number"),
    );
  }
});

test("exact folding is source scoped, unrelated facts and uneconomical edits stay intact", () => {
  const index = new AssistantParagraphIndex();
  index.project(base, "1.1.1");
  assert.match(index.project(base, "2.1.1"), /Prior assistant paragraph #1\.1\.1/);
  const unrelated = "Independent result with different evidence. ".repeat(12);
  assert.equal(index.project(unrelated, "3.1.1"), unrelated);
  const short = "x".repeat(ASSISTANT_PARAGRAPH_LIMITS.minimumCharacters);
  assert.equal(index.project(short, "4.1.1"), short);
  assert.equal(index.project(short.replaceAll("x", "y"), "5.1.1"), short.replaceAll("x", "y"));
  assert.equal(
    index.project("z".repeat(ASSISTANT_PARAGRAPH_LIMITS.maximumCharacters + 1), "6.1.1").length,
    ASSISTANT_PARAGRAPH_LIMITS.maximumCharacters + 1,
  );
});

test("candidate storage and edit work have deterministic request-local bounds", () => {
  const index = new AssistantParagraphIndex();
  for (let i = 0; i < ASSISTANT_PARAGRAPH_LIMITS.dictionaryEntries * 3; i++) {
    const text = `${String(i).padStart(4, "0")} ${String.fromCodePoint(0x4000 + i).repeat(400)}`;
    assert.equal(index.project(text, `${i}.1.1`), text);
  }
  assert.ok(index.diagnostics.budgetSkippedCount > 0);
  const other = new AssistantParagraphIndex();
  assert.equal(other.project(base, "1.1.1"), base, "a fresh request has no inherited dictionary");
});

test("interleaved unrelated findings do not hide an older near-duplicate source", () => {
  const index = new AssistantParagraphIndex();
  index.project(base, "1.1.1");
  for (let i = 0; i < 20; i++)
    index.project(String.fromCodePoint(0x4000 + i).repeat(base.length), `${i + 2}.1.1`);
  assert.match(
    index.project(base.replace("should not", "must not"), "22.1.1"),
    /Prior assistant paragraph #1\.1\.1/,
  );
});

test("exhausted comparison budget keeps new prose and still permits exact references", () => {
  const index = new AssistantParagraphIndex();
  const fixture = (i: number) =>
    `Shared edge ${String.fromCodePoint(0x4000 + i).repeat(300)} shared ending`;
  for (let i = 0; i < 50; i++) assert.equal(index.project(fixture(i), `${i}.1.1`), fixture(i));
  assert.ok(50 < ASSISTANT_PARAGRAPH_LIMITS.dictionaryEntries);
  assert.ok(
    index.diagnostics.budgetSkippedCount > 0,
    "comparison limit, not storage limit, stopped expensive work",
  );
  assert.match(index.project(fixture(0), "51.1.1"), /exact repeat/);
});
