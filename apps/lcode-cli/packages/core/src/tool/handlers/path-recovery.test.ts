import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import test from "node:test";
import { createFileSystemError, isCoreError, type FileSystemPort } from "@lcode/contracts";
import type { ToolExecutionContext } from "../types.js";
import { projectExecutionErrorPayload } from "../../errors/error-payload.js";
import { globToolEntry } from "./glob.js";
import { grepToolEntry } from "./grep.js";
import { readToolEntry } from "./read.js";

const workspace = resolve("recovery fixture");

function context(fileSystemPort: Partial<FileSystemPort>) {
  return {
    workingDirectory: workspace,
    workspaceRoot: workspace,
    fileSystemPort,
    readFileState: new Map(),
  } as ToolExecutionContext;
}

test("Read rejects directories consistently across text, image and PDF without extra remote calls", async () => {
  const targets = [
    join(workspace, "child folder"),
    join(workspace, "sample.png"),
    join(workspace, "sample.pdf"),
  ];
  const stats: string[] = [];
  const ctx = {
    ...context({
      stat: async ({ path }) => {
        stats.push(path);
        return { path, kind: "directory", sizeBytes: 0 };
      },
      readBinaryFile: async ({ path }) => {
        stats.push(path);
        throw createFileSystemError({
          code: "is_directory",
          message: "Fixture media path is a directory",
        });
      },
    }),
    imageProcessorPort: {},
    model: { properties: { inputFormat: { supportsPdf: true, supportsImage: true } } },
  } as ToolExecutionContext;
  for (const target of targets) {
    await assert.rejects(readToolEntry.handler({ file_path: target }, ctx), (error: unknown) => {
      assert.ok(isCoreError(error));
      assert.equal(error.context?.code, "read_target_is_directory");
      assert.equal(error.recoverable, true);
      assert.ok(error.message.includes(JSON.stringify(target)));
      assert.match(error.message, /Glob.*projectMemberId/s);
      return true;
    });
  }
  assert.deepEqual(stats, targets);
  assert.equal(ctx.readFileState?.size, 0);
});

test("Read gives the same recovery when a routed adapter reports the path became a directory", async () => {
  const path = join(workspace, "changed");
  const cause = Object.assign(new Error("Fixture directory changed"), {
    name: "FileSystemPortError",
    code: "is_directory",
  });
  const ctx = context({
    stat: async () => ({ path, kind: "file", sizeBytes: 1 }),
    readTextFileRange: async () => {
      throw cause;
    },
  });
  await assert.rejects(readToolEntry.handler({ file_path: path }, ctx), (error: unknown) => {
    assert.ok(isCoreError(error));
    assert.equal(error.context?.code, "read_target_is_directory");
    assert.equal(error.cause, cause);
    const projected = projectExecutionErrorPayload(error);
    assert.equal(projected.code, "read_target_is_directory");
    assert.match(projected.message, /Use Glob/);
    return true;
  });
});

test("Glob and Grep give a recovery path for missing targets without hiding permission errors", async () => {
  for (const [tool, operation] of [
    [globToolEntry, "searchFiles"],
    [grepToolEntry, "searchText"],
  ] as const) {
    const path = join(workspace, "unknown folder");
    const missing = createFileSystemError({ code: "not_found", message: "Fixture not found" });
    await assert.rejects(
      tool.handler(
        { path, pattern: "sample" },
        context({
          [operation]: async () => {
            throw missing;
          },
        }),
      ),
      (error: unknown) => {
        assert.ok(isCoreError(error));
        assert.equal(error.context?.code, "search_target_not_found");
        assert.equal(error.cause, missing);
        assert.match(error.message, /confirmed parent directory/);
        assert.match(projectExecutionErrorPayload(error).message, /confirmed parent directory/);
        return true;
      },
    );
    const denied = createFileSystemError({ code: "permission_denied", message: "Fixture denied" });
    await assert.rejects(
      tool.handler(
        { path, pattern: "sample" },
        context({
          [operation]: async () => {
            throw denied;
          },
        }),
      ),
      (error: unknown) => error === denied,
    );
  }
});
