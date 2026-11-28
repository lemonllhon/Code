import assert from "node:assert/strict";
import test from "node:test";
import {
  GlobInputSchema,
  ListWorkflowRunsInputSchema,
  ReadSessionContextInputSchema,
  SessionHistorySearchInputSchema,
  VideoInspectInputSchema,
} from "@lcode/contracts";
import { globToolEntry } from "../handlers/glob.js";
import { listWorkflowRunsToolEntry } from "../handlers/list-workflow-runs.js";
import { readSessionContextToolEntry } from "../handlers/read-session-context.js";
import { sessionHistorySearchToolEntry } from "../handlers/session-history-search.js";
import { videoInspectToolEntry } from "../handlers/video-inspect.js";
import { validateInitialModelToolInput } from "./validation.js";

const session = { sessionId: "sess_fixture", query: "notes" };
const archive = { toolCallId: "fixture", contentHash: "a".repeat(64), startLine: 3 };

const cases = [
  {
    name: "Glob.limit",
    entry: globToolEntry,
    schema: GlobInputSchema,
    cap: 1000,
    input: (limit: unknown) => ({ pattern: "*.ts", offset: 5, limit }),
  },
  {
    name: "ListWorkflowRuns.limit",
    entry: listWorkflowRunsToolEntry,
    schema: ListWorkflowRunsInputSchema,
    cap: 50,
    input: (limit: unknown) => ({ statuses: ["running"], limit }),
  },
  {
    name: "SessionHistorySearch.limit",
    entry: sessionHistorySearchToolEntry,
    schema: SessionHistorySearchInputSchema,
    cap: 10,
    input: (limit: unknown) => ({ query: "fixture", limit }),
  },
  {
    name: "ReadSessionContext.maxTokens",
    entry: readSessionContextToolEntry,
    schema: ReadSessionContextInputSchema,
    cap: 12000,
    input: (maxTokens: unknown) => ({ ...session, maxTokens }),
  },
  {
    name: "ReadSessionContext.toolResults[].maxLines",
    entry: readSessionContextToolEntry,
    schema: ReadSessionContextInputSchema,
    cap: 5000,
    input: (maxLines: unknown) => ({ ...session, toolResults: [{ ...archive, maxLines }] }),
  },
  {
    name: "VideoInspect.count",
    entry: videoInspectToolEntry,
    schema: VideoInspectInputSchema,
    cap: 12,
    input: (count: unknown) => ({ file_path: "fixture.mp4", action: "frames", count }),
  },
];

for (const { name, entry, schema, cap, input } of cases) {
  test(`${name} admits larger requests and delivers the same effective budget`, () => {
    const capped = schema.parse(input(cap));
    assert.partialDeepStrictEqual(capped, input(cap));
    for (const size of [cap + 1, Number.MAX_SAFE_INTEGER]) {
      assert.equal(validateInitialModelToolInput(input(size), entry), undefined);
      assert.deepEqual(schema.parse(input(size)), capped);
    }
    assert.partialDeepStrictEqual(schema.parse(input(2)), input(2));
    assert.ok(schema.safeParse(input(undefined)).success);
    for (const value of [0, -1, 1.5, null, "10"])
      assert.ok(validateInitialModelToolInput(input(value), entry));
    for (const value of [null, "10", Infinity, NaN])
      assert.equal(schema.safeParse(input(value)).success, false);
  });
}

test("direct list callers retain legacy numeric normalization and defaults", () => {
  const history = (limit?: number) =>
    SessionHistorySearchInputSchema.parse({ query: "notes", limit }).limit;
  const workflows = (limit?: number) => ListWorkflowRunsInputSchema.parse({ limit }).limit;
  assert.equal(history(), 5);
  assert.equal(workflows(), 20);
  for (const parse of [history, workflows]) {
    assert.equal(parse(3.9), 3);
    assert.equal(parse(-1), 1);
  }
});
