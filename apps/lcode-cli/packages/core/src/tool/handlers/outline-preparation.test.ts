import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { OUTLINE_DEFAULT_MAX_SYMBOLS, type OutlineOutput } from "@lcode/contracts";
import { prepareTurnWaitFiles } from "../../runtime/helpers/turn-wait-files.js";
import { createReadFileStateKey } from "../read-file-state.js";
import type { ReadFileStateMap, ToolExecutionContext } from "../types.js";
import { outlineToolEntry } from "./outline.js";
import { prepareOutline, readPreparedOutline } from "./outline-preparation.js";

const root = resolve("fixture");
const path = resolve(root, "source.ts");
const source = "export const alpha = 1;\nexport const beta = 2;\n";

test("truncated and in-place changed snapshots cannot satisfy a larger or newer query", () => {
  const cap = OUTLINE_DEFAULT_MAX_SYMBOLS + 1;
  const entry = {
    path,
    content: source.repeat(cap),
    isPartialView: false,
    readAt: new Date(1),
    sourceTool: "Read" as const,
  };
  const reads = new Map([[createReadFileStateKey(path, 1, undefined), entry]]);
  assert.equal(prepareOutline(entry), true);
  assert.equal(readPreparedOutline(reads, path, entry.content, cap)?.symbols.length, cap);
  assert.ok(!readPreparedOutline(reads, path, entry.content, cap + 1));
  entry.content = source;
  assert.ok(!readPreparedOutline(reads, path, source, cap));
  assert.equal(prepareOutline(entry), true);
  assert.equal(readPreparedOutline(reads, path, source, cap + 1)?.symbols.length, 2);
});

test("Outline reuses the exact authorized snapshot only after a successful read", async (t) => {
  const key = createReadFileStateKey(path, 1, undefined);
  const entry = {
    path,
    content: source,
    isPartialView: false,
    readAt: new Date(1),
    sourceTool: "Read" as const,
  };
  const readFileState: ReadFileStateMap = new Map([[key, entry]]);
  const signal = new AbortController().signal;
  const lookup = t.mock.method(readFileState, "get");
  const events: string[] = [];
  let content = source;
  let denied = false;
  const context = {
    workspaceRoot: root,
    workingDirectory: root,
    abortSignal: signal,
    readFileState,
    fileSystemPort: {
      stat: async () => ({ kind: "file" }),
      readTextFile: async () => {
        events.push("read");
        if (denied) throw new Error("fixture denied");
        return { content };
      },
    },
  } as unknown as ToolExecutionContext;
  const run = async (args = {}) =>
    (await outlineToolEntry.handler({ file_path: path, ...args }, context)) as OutlineOutput;
  const cold = await run();
  events.length = 0;
  assert.equal(readPreparedOutline(readFileState, path, source, 301), undefined);
  assert.deepEqual(
    await prepareTurnWaitFiles({ currentTurnFileChanges: new Map(), readFileState }, signal, [
      path,
    ]),
    { outlines: 1 },
  );
  assert.deepEqual(events, []);
  assert.deepEqual(readFileState.get(key), entry);
  assert.equal(readPreparedOutline(readFileState, path, source, 301)?.symbols.length, 2);

  denied = true;
  const calls = lookup.mock.callCount();
  await assert.rejects(run(), /fixture denied/);
  assert.equal(lookup.mock.callCount(), calls);
  denied = false;
  const warm = await run();
  assert.ok(lookup.mock.callCount() > calls);
  assert.deepEqual(events, ["read", "read"]);
  assert.deepEqual(warm, cold);
  warm.symbols[0]!.name = "mutated";
  assert.deepEqual(await run(), cold);
  assert.equal((await run({ max_symbols: 1 })).truncated, true);
  assert.equal((await run({ query: "alpha" })).symbols[0]?.name, "alpha");

  content = source.replace("alpha", "delta");
  assert.equal(readPreparedOutline(readFileState, path, content, 301), undefined);
  assert.equal((await run()).symbols[0]?.name, "delta");
  readFileState.set(key, { ...entry });
  assert.equal(readPreparedOutline(readFileState, path, source, 301), undefined);
});
