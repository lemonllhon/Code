import assert from "node:assert/strict";
import test from "node:test";
import type { FileSystemPort } from "@lcode/contracts";
import type { ToolExecutionContext } from "../execution-context.js";
import { ToolRegistryImpl } from "../registry.js";
import { registerBuiltInTools } from "./index.js";
import { globToolEntry } from "./glob.js";
import { grepToolEntry } from "./grep.js";
import { GrepOutputSchema, GlobOutputSchema } from "@lcode/contracts";

test("both search tools report an explicit continuation without hiding empty results", () => {
  const glob = globToolEntry.formatModelContent!({
    filenames: ["a.ts"],
    numFiles: 1,
    truncated: true,
    appliedLimit: 1,
    appliedOffset: 30,
  });
  assert.match(String(glob), /offset: 31/);
  const grep = grepToolEntry.formatModelContent!({
    mode: "content",
    content: "a.ts:1:owner",
    filenames: [],
    numFiles: 1,
    numLines: 2,
    truncated: true,
    appliedLimit: 60,
    appliedOffset: 60,
  });
  assert.match(String(grep), /offset: 120/);
  assert.match(
    String(
      grepToolEntry.formatModelContent!({
        mode: "files_with_matches",
        filenames: [],
        numFiles: 0,
        truncated: false,
      }),
    ),
    /No files found/,
  );
});

test("structured search remains directly available with embedded search, respecting explicit tool restrictions", () => {
  const registry = new ToolRegistryImpl();
  registerBuiltInTools(registry, { embeddedSearchEnabled: true });
  assert.ok(registry.has("Glob"));
  assert.ok(registry.has("Grep"));
  const limited = new ToolRegistryImpl();
  registerBuiltInTools(limited, {
    embeddedSearchEnabled: true,
    allowedTools: ["Read", "Glob"],
    disallowedTools: ["Glob"],
  });
  assert.deepEqual(limited.list(), ["Read"]);
});

test("Glob pagination and Grep ranges go to the filesystem port without shell interpolation", async () => {
  for (const root of ["C:\\项目 Space\\[repo]", "/fixture/项目 Space/[repo]"]) {
    const requests: unknown[] = [];
    const fs = {
      searchFiles: async (r: unknown) => {
        requests.push(r);
        return { durationMs: 1, files: [], truncated: false };
      },
      searchText: async (r: unknown) => {
        requests.push(r);
        return {
          durationMs: 1,
          files: [],
          entries: [],
          mode: "files_with_matches",
          truncated: false,
        };
      },
    } as unknown as FileSystemPort;
    const context = {
      workingDirectory: root,
      workspaceRoot: root,
      fileSystemPort: fs,
      abortSignal: new AbortController().signal,
    } as ToolExecutionContext;
    await globToolEntry.handler({ pattern: "*.{ts,tsx}" }, context);
    await globToolEntry.handler({ pattern: "*missing*", limit: 3, offset: 30 }, context);
    await grepToolEntry.handler({ pattern: "owner", glob: "*.tsx" }, context);
    await grepToolEntry.handler({ pattern: "owner", head_limit: 0, offset: 60 }, context);
    assert.equal((requests[0] as { maxResults: number }).maxResults, 30);
    assert.equal((requests[1] as { maxResults: number }).maxResults, 3);
    assert.equal((requests[1] as { offset: number }).offset, 30);
    assert.equal((requests[2] as { headLimit: number }).headLimit, 60);
    assert.equal((requests[3] as { headLimit: number }).headLimit, 0);
    const oversizedPage = await globToolEntry.handler(
      { pattern: "*.ts", offset: 30, limit: 2000 },
      context,
    );
    assert.partialDeepStrictEqual(requests[4], { maxResults: 1000, offset: 30 });
    assert.partialDeepStrictEqual(oversizedPage, { appliedLimit: 1000, appliedOffset: 30 });
  }
});

test("incomplete searches never announce no matches, an exact count or offset continuation", async () => {
  const fileSystemPort = {
    searchText: async () => ({
      mode: "count",
      durationMs: 1,
      files: [],
      entries: [],
      numMatches: 0,
      truncated: true,
      incompleteReason: "timeout",
      maxFileSizeBytes: 8 * 1024 * 1024,
    }),
    searchFiles: async () => ({
      durationMs: 1,
      files: [],
      truncated: true,
      incompleteReason: "output_limit",
    }),
  } as unknown as FileSystemPort;
  const context = {
    workingDirectory: process.cwd(),
    workspaceRoot: process.cwd(),
    fileSystemPort,
    abortSignal: new AbortController().signal,
  } as ToolExecutionContext;
  const grep = GrepOutputSchema.parse(
    await grepToolEntry.handler({ pattern: "fixture", output_mode: "count" }, context),
  );
  assert.equal(grep.numMatches, undefined);
  assert.equal(grep.maxFileSizeBytes, 8 * 1024 * 1024);
  const glob = GlobOutputSchema.parse(await globToolEntry.handler({ pattern: "*.ts" }, context));
  for (const text of [
    grepToolEntry.formatModelContent!(grep),
    globToolEntry.formatModelContent!(glob),
  ]) {
    assert.match(String(text), /^\[Search incomplete:/u);
    assert.doesNotMatch(String(text), /No files found|No matches found|offset:|Found 0/iu);
    assert.match(String(text), /Narrow/);
  }
});
