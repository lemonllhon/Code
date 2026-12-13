import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  PRESENT_TOOL_NAME,
  parseCompletedToolPartMetadata,
  type FileSystemPort,
} from "@lcode/contracts";
import { createToolResultDisplay } from "../executor/result-display.js";
import { createProjectToolRouting, PROJECT_NATIVE_TOOLS } from "../project-routing.js";
import type { ToolExecutionContext } from "../types.js";
import { presentToolEntry } from "./present.js";

function createNodeFsPort(): FileSystemPort {
  return {
    stat: async (target) => {
      const targetPath = typeof target === "string" ? target : target.path;
      try {
        const info = await stat(targetPath);
        return {
          path: targetPath,
          kind: info.isDirectory() ? "directory" : info.isFile() ? "file" : "other",
          mtimeMs: info.mtimeMs,
          sizeBytes: info.size,
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return { path: targetPath, kind: "missing", mtimeMs: 0, sizeBytes: 0 };
        }
        throw error;
      }
    },
  } as FileSystemPort;
}

function createContext(workspaceRoot: string, fsPort = createNodeFsPort()): ToolExecutionContext {
  return {
    fileSystemPort: fsPort,
    readFileState: new Map(),
    sessionId: "sess-present" as ToolExecutionContext["sessionId"],
    signal: new AbortController().signal,
    toolCallId: "call-present-1" as ToolExecutionContext["toolCallId"],
    workingDirectory: workspaceRoot,
    workspaceRoot,
  } as ToolExecutionContext;
}

test("Present validates regular files, avoids shipping file contents, and round-trips strict display metadata", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-present-test-"));
  try {
    const reportPath = join(dir, "docs", "report.md");
    const htmlPath = join(dir, "dist", "index.html");
    await mkdir(join(dir, "docs"), { recursive: true });
    await mkdir(join(dir, "dist"), { recursive: true });
    await writeFile(reportPath, "# Architecture Report\n\nAll checks green.\n", "utf8");
    await writeFile(htmlPath, "<!doctype html><html><body>OK</body></html>", "utf8");

    assert.equal(presentToolEntry.metadata.name, PRESENT_TOOL_NAME);
    assert.equal(presentToolEntry.metadata.readOnly, true);

    const output = await presentToolEntry.handler(
      {
        files: [
          {
            file_path: "docs/report.md",
            title: "架构审阅报告",
            description: "含边界与性能验证结论",
          },
          {
            file_path: htmlPath,
            title: "可视化看板",
          },
        ],
      },
      createContext(dir),
    );

    assert.equal(output.files.length, 2);
    assert.equal(output.files[0]?.file_path, reportPath);
    assert.equal(output.files[0]?.title, "架构审阅报告");
    assert.equal(output.files[0]?.description, "含边界与性能验证结论");
    assert.ok((output.files[0]?.size_bytes ?? 0) > 10);
    assert.equal("content" in (output.files[0] ?? {}), false);

    const display = createToolResultDisplay(PRESENT_TOOL_NAME, output);
    assert.ok(display);
    assert.equal(display.kind, "present_deliverables");

    const parsedMeta = parseCompletedToolPartMetadata({
      schemaVersion: 1,
      display,
    });
    assert.deepEqual(parsedMeta?.display, {
      kind: "present_deliverables",
      files: [
        {
          path: reportPath,
          sizeBytes: output.files[0]!.size_bytes,
          title: "架构审阅报告",
          description: "含边界与性能验证结论",
        },
        {
          path: htmlPath,
          sizeBytes: output.files[1]!.size_bytes,
          title: "可视化看板",
        },
      ],
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Present rejects missing paths, directories, and cross-member batches while supporting PROJECT_NATIVE_TOOLS", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-present-err-"));
  const secondDir = await mkdtemp(join(tmpdir(), "lcode-present-member2-"));
  try {
    await mkdir(join(dir, "subdir"), { recursive: true });
    const memberFile = join(secondDir, "artifact.json");
    await writeFile(memberFile, '{"ok":true}\n', "utf8");

    await assert.rejects(
      () =>
        presentToolEntry.handler(
          { files: [{ file_path: "missing.md" }] },
          createContext(dir),
        ),
      /not found|does not exist/i,
    );

    await assert.rejects(
      () =>
        presentToolEntry.handler(
          { files: [{ file_path: "subdir" }] },
          createContext(dir),
        ),
      /regular file|directory/i,
    );

    await assert.rejects(
      () =>
        presentToolEntry.handler(
          {
            files: [
              { file_path: "a.md", projectMemberId: "member-a" },
              { file_path: "b.md", projectMemberId: "member-b" },
            ],
          },
          createContext(dir),
        ),
      /same projectMemberId/i,
    );

    assert.equal(PROJECT_NATIVE_TOOLS.has(PRESENT_TOOL_NAME), true);
    const routing = createProjectToolRouting({
      ownerId: "owner-1",
      call: async () => {
        throw new Error("unexpected remote call for local member");
      },
      snapshot: () => ({
        origin: { workspacePath: dir },
        execution: { workspacePath: dir },
        members: [
          { memberId: "m1", bindingId: "b1", label: "Primary", workspacePath: dir },
          { memberId: "m2", bindingId: "b2", label: "Secondary", workspacePath: secondDir },
        ],
      }),
    });
    const resolved = routing.resolve(PRESENT_TOOL_NAME, {
      files: [{ file_path: "artifact.json", projectMemberId: "m2" }],
    });
    assert.equal(resolved?.getWorkspaceRoot?.(), secondDir);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(secondDir, { recursive: true, force: true });
  }
});
