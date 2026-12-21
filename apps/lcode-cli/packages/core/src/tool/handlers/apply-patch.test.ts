import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { previewDigest } from "./lsp-evidence.js";
import { mkdir, mkdtemp, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  APPLY_PATCH_TOOL_NAME,
  AgentErrorCode,
  FileSystemPortError,
  RewindScope,
  SessionEventType,
  createSessionId,
  createToolCallId,
  createTraceId,
  createTurnId,
  parseWorkspaceCheckpointArtifact,
  type ArtifactStorePort,
  type FileSystemPort,
  type MessageId,
  type SessionEvent,
  type SessionEventStore,
  type ToolExecutionResult,
  type TraceContext,
} from "@lcode/contracts";
import {
  getFileMutationCheckpointCandidate,
  stringifyWorkspaceCheckpointArtifact,
} from "../../runtime/helpers/rewind.js";
import { buildWorkspaceFileRewindPlan } from "../../runtime/methods/file-rewind-plan.js";
import { restoreWorkspaceCheckpointFiles } from "../../runtime/methods/workspace-fork.js";
import { READ_ONLY_MUTATING_TOOLS } from "../../subagent/child-runtime-kernel.js";
import { wrapToolOperationAdmissionWithWriteScope } from "../../subagent/write-scope.js";
import { PROJECT_NATIVE_TOOLS } from "../project-routing.js";
import { createReadFileStateKey, findLatestReadFileState } from "../read-file-state.js";
import { isToolHandlerFailure } from "../executor/errors.js";
import type { ReadFileStateMap, ToolExecutionContext } from "../types.js";
import { applyPatchToolEntry } from "./apply-patch.js";
import { builtInTools } from "./index.js";

function createRealFsPort(onMutate?: (path: string) => void): FileSystemPort {
  const revisionOf = (mtimeMs: number, sizeBytes: number) => ({
    id: `${Math.trunc(mtimeMs)}:${sizeBytes}`,
    mtimeMs,
    sizeBytes,
  });

  return {
    stat: async (req) => {
      const targetPath = typeof req === "string" ? req : req.path;
      try {
        const info = await stat(targetPath);
        return {
          path: targetPath,
          kind: info.isDirectory() ? "directory" : info.isFile() ? "file" : "other",
          mtimeMs: info.mtimeMs,
          sizeBytes: info.size,
          revision: revisionOf(info.mtimeMs, info.size),
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          throw new FileSystemPortError({
            code: "not_found",
            message: `File not found: ${targetPath}`,
            path: targetPath,
          });
        }
        throw error;
      }
    },
    readTextFile: async (req) => {
      try {
        const buf = await readFile(req.path);
        const info = await stat(req.path);
        const content = buf.toString("utf8");
        return {
          path: req.path,
          content,
          encoding: "utf8",
          lineEndings: content.includes("\r\n") ? "CRLF" : "LF",
          byteLength: buf.byteLength,
          lineCount: content.split(/\r?\n/u).length,
          revision: revisionOf(info.mtimeMs, info.size),
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          throw new FileSystemPortError({
            code: "not_found",
            message: `File not found: ${req.path}`,
            path: req.path,
          });
        }
        throw error;
      }
    },
    writeTextFile: async (req) => {
      await mkdir(dirname(req.path), { recursive: true });
      const normalized =
        req.lineEndings === "CRLF"
          ? req.content.replace(/\r?\n/gu, "\r\n")
          : req.content.replace(/\r\n/gu, "\n");
      await writeFile(req.path, normalized, "utf8");
      onMutate?.(req.path);
      const info = await stat(req.path);
      return {
        path: req.path,
        bytesWritten: Buffer.byteLength(normalized, "utf8"),
        created: Boolean(req.expectedMissing),
        encoding: "utf8",
        lineEndings: req.lineEndings ?? "LF",
        revision: revisionOf(info.mtimeMs, info.size),
      };
    },
    removeFile: async (req) => {
      try {
        await unlink(req.path);
        onMutate?.(req.path);
        return { path: req.path, removed: true };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT" && req.missingOk) {
          return { path: req.path, removed: false };
        }
        throw error;
      }
    },
  } as FileSystemPort;
}

async function seedReadState(readFileState: ReadFileStateMap, filePath: string): Promise<void> {
  const content = (await readFile(filePath, "utf8")).replace(/\r\n/gu, "\n");
  const info = await stat(filePath);
  readFileState.set(createReadFileStateKey(filePath, 1, undefined), {
    path: filePath,
    content,
    isPartialView: false,
    readAt: new Date(),
    sourceTool: "Read",
    revisionId: `${Math.trunc(info.mtimeMs)}:${info.size}`,
    mtimeMs: Math.trunc(info.mtimeMs),
    sizeBytes: info.size,
  });
}

function createExecContext(
  workspaceRoot: string,
  fsPort: FileSystemPort,
  readFileState: ReadFileStateMap,
  mutatedByContext: string[],
): ToolExecutionContext {
  return {
    abortSignal: new AbortController().signal,
    fileSystemPort: fsPort,
    readFileState,
    recordFileMutation: (path) => mutatedByContext.push(path),
    sessionId: createSessionId(),
    spanId: "span-1" as ToolExecutionContext["spanId"],
    toolCallId: createToolCallId(),
    traceId: createTraceId(),
    turnId: createTurnId(),
    workingDirectory: workspaceRoot,
    workspaceRoot,
  } as ToolExecutionContext;
}

test("ApplyPatch atomically adds, updates (4-pass matching), moves, and deletes files and supports full one-click multi-file rewind", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-apply-patch-ok-"));
  try {
    const editPath = join(dir, "src", "edit.ts");
    const oldPath = join(dir, "src", "old.ts");
    const movedPath = join(dir, "src", "moved", "renamed.ts");
    const obsoletePath = join(dir, "src", "obsolete.ts");
    const addedPath = join(dir, "src", "added.ts");

    await mkdir(join(dir, "src"), { recursive: true });
    const initialEdit =
      "export const title = \u201CHello World\u201D;   \nexport const count = 1;\n";
    const initialOld = "export function legacyName() {\n  return 41;\n}\n";
    const initialObsolete = "// temporary file\nexport const dead = true;\n";
    await writeFile(editPath, initialEdit, "utf8");
    await writeFile(oldPath, initialOld, "utf8");
    await writeFile(obsoletePath, initialObsolete, "utf8");

    const fsMutations: string[] = [];
    const contextMutations: string[] = [];
    const fsPort = createRealFsPort((p) => fsMutations.push(p));
    const readState: ReadFileStateMap = new Map();
    await seedReadState(readState, editPath);
    await seedReadState(readState, oldPath);
    await seedReadState(readState, obsoletePath);

    const patch = [
      "*** Begin Patch",
      "*** Add File: src/added.ts",
      "+export const added = true;",
      "+export const version = 2;",
      "*** Update File: src/edit.ts",
      "@@",
      '-export const title = "Hello World";',
      '+export const title = "Hello LCode";',
      " export const count = 1;",
      "+export const extra = 2;",
      "*** Update File: src/old.ts",
      "*** Move to: src/moved/renamed.ts",
      "@@",
      "-export function legacyName() {",
      "-  return 41;",
      "+export function modernName() {",
      "+  return 42;",
      " }",
      "*** Delete File: src/obsolete.ts",
      "*** End Patch",
    ].join("\n");

    const output = await applyPatchToolEntry.handler(
      { patch },
      createExecContext(dir, fsPort, readState, contextMutations),
    );
    assert.equal("errorCode" in (output as Record<string, unknown>), false);

    // Verify all 5 disk paths reflect the committed multi-file patch
    assert.equal(
      await readFile(addedPath, "utf8"),
      "export const added = true;\nexport const version = 2;\n",
    );
    assert.equal(
      await readFile(editPath, "utf8"),
      'export const title = "Hello LCode";\nexport const count = 1;\nexport const extra = 2;\n',
    );
    assert.equal(
      await readFile(movedPath, "utf8"),
      "export function modernName() {\n  return 42;\n}\n",
    );
    await assert.rejects(() => stat(oldPath), /ENOENT/);
    await assert.rejects(() => stat(obsoletePath), /ENOENT/);

    // Verify readFileState & mutation notifications updated for VFS/LSP invalidation
    assert.ok(findLatestReadFileState(readState, addedPath));
    assert.ok(findLatestReadFileState(readState, editPath));
    assert.ok(findLatestReadFileState(readState, movedPath));
    assert.equal(findLatestReadFileState(readState, oldPath), undefined);
    assert.equal(findLatestReadFileState(readState, obsoletePath), undefined);
    assert.equal(fsMutations.length >= 5, true);
    assert.equal(contextMutations.length >= 5, true);

    // Verify multi-file WorkspaceCheckpointArtifact creation, rewind plan validation, and 1-click restore!
    const candidate = getFileMutationCheckpointCandidate(output);
    assert.ok(candidate);
    assert.equal(candidate.files.length, 5);

    const fakeResult = {
      duration: 10,
      modelContent: "ok",
      output,
      startedAt: new Date(),
      success: true,
      toolCallId: createToolCallId(),
      toolName: APPLY_PATCH_TOOL_NAME,
    } as unknown as ToolExecutionResult;
    const artifactJson = stringifyWorkspaceCheckpointArtifact(candidate, fakeResult);
    const parsedArtifact = parseWorkspaceCheckpointArtifact(JSON.parse(artifactJson));
    assert.equal(parsedArtifact.provenance, "builtin_file_tool");
    assert.equal(parsedArtifact.files.length, 5);

    const sessionId = createSessionId();
    const traceContext = {
      sessionId,
      spanId: "sp-1",
      traceId: createTraceId(),
      turnId: createTurnId(),
    } as unknown as TraceContext;
    const checkpointEvent: SessionEvent = {
      id: "ev-cp-patch" as SessionEvent["id"],
      sessionId,
      traceId: traceContext.traceId,
      turnId: traceContext.turnId,
      sequenceNumber: 1,
      timestamp: new Date(),
      type: SessionEventType.CheckpointCreated,
      payload: {
        checkpointId: "cp-apply-patch",
        messageId: "msg-u1" as MessageId,
        targetMessageId: "msg-u1" as MessageId,
        scope: RewindScope.Workspace,
        snapshotRef: "artifact://cp-apply-patch",
        fileCount: parsedArtifact.files.length,
      },
    };
    const rewindPlan = await buildWorkspaceFileRewindPlan.call(
      {
        artifactStore: {
          readToolResultArtifact: async () => ({ content: artifactJson }),
        } as unknown as ArtifactStorePort,
        eventStore: {
          getEvents: async () => [checkpointEvent],
        } as unknown as SessionEventStore,
        fileSystemPort: fsPort,
        rootTraceContext: traceContext,
        sessionId,
        workspaceRoot: dir,
      },
      { targetMessageId: "msg-u1" as MessageId, traceContext },
    );
    assert.equal(rewindPlan.canApply, true);
    assert.equal(rewindPlan.unsafeFiles.length, 0);
    assert.equal(rewindPlan.safeFiles.length, 5);

    await restoreWorkspaceCheckpointFiles(
      {
        fileSystemPort: fsPort,
      } as never,
      parsedArtifact.files,
      traceContext,
    );

    // Every file must be back to its exact pre-patch disk state!
    await assert.rejects(() => stat(addedPath), /ENOENT/);
    await assert.rejects(() => stat(movedPath), /ENOENT/);
    assert.equal(await readFile(editPath, "utf8"), initialEdit);
    assert.equal(await readFile(oldPath, "utf8"), initialOld);
    assert.equal(await readFile(obsoletePath, "utf8"), initialObsolete);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("semantic patch reports a second-file failure without repeating earlier writes", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "semantic-conflict-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const state: ReadFileStateMap = new Map();
  const paths = ["one.ts", "two.ts", "three.ts"];
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  for (const name of paths) {
    await writeFile(join(root, name), "let old;\n");
    await seedReadState(state, join(root, name));
  }
  const port = createRealFsPort();
  const write = port.writeTextFile.bind(port);
  port.writeTextFile = async (req, options) => {
    if (req.path.endsWith("two.ts")) throw new Error("revision changed");
    return write(req, options);
  };
  const context = createExecContext(root, port, state, []);
  context.allowLspRead = async () => true;
  const patch = [
    "*** Begin Patch",
    ...paths.map((name) => "*** Update File: " + name + "\n@@\n-let old;\n+let fresh;"),
    "*** End Patch",
  ].join("\n");
  const semantic = {
    operation: "previewRename",
    file_path: "one.ts",
    line: 1,
    character: 5,
    query: "fresh",
    digest: previewDigest(
      context,
      join(root, "one.ts"),
      "previewRename",
      1,
      5,
      "fresh",
      hash(patch),
    ),
  };
  context.lspPort = {
    query: async () => ({
      operation: "previewRename",
      status: "ok",
      omitted: 0,
      truncated: false,
      preview: {
        text: "fresh",
        patch,
        digest: hash(patch),
        files: paths.map((file_path) => ({
          file_path,
          before: hash("let old;\n"),
          after: hash("let fresh;\n"),
        })),
      },
    }),
  };
  const outcome = await applyPatchToolEntry.handler({ patch, semantic }, context);
  assert.deepEqual(JSON.parse((outcome as { message: string }).message), {
    committed: ["one.ts"],
    failed: "two.ts",
    pending: ["three.ts"],
  });
  assert.equal(await readFile(join(root, "one.ts"), "utf8"), "let fresh;\n");
  assert.equal(await readFile(join(root, "three.ts"), "utf8"), "let old;\n");
});

test("semantic patch rechecks preview, read authorization, exact content and stale retry", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "semantic-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "a.ts");
  await writeFile(path, "let old;");
  const state: ReadFileStateMap = new Map();
  await seedReadState(state, path);
  const context = createExecContext(root, createRealFsPort(), state, []);
  const patch = "*** Begin Patch\n*** Update File: a.ts\n@@\n-let old;\n+let fresh;\n*** End Patch";
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  const semantic = {
    operation: "previewRename",
    file_path: "a.ts",
    line: 1,
    character: 5,
    query: "fresh",
    digest: previewDigest(context, join(root, "a.ts"), "previewRename", 1, 5, "fresh", hash(patch)),
  };
  context.lspPort = {
    query: async () => ({
      operation: "previewRename",
      status: "ok",
      omitted: 0,
      truncated: false,
      preview: {
        text: "fresh",
        patch,
        digest: hash(patch),
        files: [{ file_path: "a.ts", before: hash("let old;"), after: hash("let fresh;") }],
      },
    }),
  };
  const apply = () => applyPatchToolEntry.handler({ patch, semantic }, context);
  await apply();
  assert.equal(await readFile(path, "utf8"), "let old;");
  context.allowLspRead = async () => true;
  const other = { ...context, remoteSessionId: "other" };
  await applyPatchToolEntry.handler({ patch, semantic }, other);
  assert.equal(await readFile(path, "utf8"), "let old;");
  await apply();
  assert.equal(await readFile(path, "utf8"), "let fresh;");
  await apply();
  assert.equal(await readFile(path, "utf8"), "let fresh;");
});

for (const ending of ["\n", "\r\n", "\r"]) {
  test(`semantic patch preserves BOM and ${JSON.stringify(ending)} on disk and in read state`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "lcode-semantic-format-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = join(root, "a.ts");
    const before = "let old;\nlet other;";
    const after = "let fresh;\nlet other;";
    const format = (text: string) => "\uFEFF" + text.replaceAll("\n", ending);
    await writeFile(file, format(before));
    const state: ReadFileStateMap = new Map();
    await seedReadState(state, file);
    const context = createExecContext(root, createRealFsPort(), state, []);
    context.allowLspRead = async () => true;
    const patch =
      "*** Begin Patch\n*** Update File: a.ts\n@@\n-let old;\n+let fresh;\n let other;\n*** End Patch";
    const hash = (s: string) => createHash("sha256").update(s).digest("hex");
    const semantic = {
      operation: "previewRename",
      file_path: "a.ts",
      line: 1,
      character: 5,
      query: "fresh",
      digest: previewDigest(context, file, "previewRename", 1, 5, "fresh", hash(patch)),
    };
    context.lspPort = {
      query: async () => ({
        operation: "previewRename",
        status: "ok",
        omitted: 0,
        truncated: false,
        preview: {
          text: "fresh",
          patch,
          digest: hash(patch),
          files: [{ file_path: "a.ts", before: hash(before), after: hash(after) }],
        },
      }),
    };
    const result = await applyPatchToolEntry.handler({ patch, semantic }, context);
    assert.deepEqual(await readFile(file), Buffer.from(format(after)), JSON.stringify(result));
    assert.equal(
      findLatestReadFileState(state, file)?.content,
      format(after).replaceAll("\r\n", "\n"),
    );
  });
}

test("semantic patch refuses partial or workspace_incomplete rename previews even when digest matches", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "semantic-partial-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "a.ts");
  await writeFile(path, "export function oldName() {}\n");
  const state: ReadFileStateMap = new Map();
  await seedReadState(state, path);
  const context = createExecContext(root, createRealFsPort(), state, []);
  context.allowLspRead = async () => true;
  const patch =
    "*** Begin Patch\n*** Update File: a.ts\n@@\n-export function oldName() {}\n+export function newName() {}\n*** End Patch";
  const hash = (s: string) => createHash("sha256").update(s).digest("hex");
  const semantic = {
    operation: "previewRename",
    file_path: "a.ts",
    line: 1,
    character: 17,
    query: "newName",
    digest: previewDigest(
      context,
      join(root, "a.ts"),
      "previewRename",
      1,
      17,
      "newName",
      hash(patch),
    ),
  };
  context.lspPort = {
    query: async () => ({
      operation: "previewRename",
      status: "partial",
      reasons: ["workspace_incomplete"],
      omitted: 0,
      truncated: false,
      preview: {
        text: "Blocked incomplete rename",
        patch,
        digest: hash(patch),
        files: [
          {
            file_path: "a.ts",
            before: hash("export function oldName() {}\n"),
            after: hash("export function newName() {}\n"),
          },
        ],
      },
    }),
  };
  const outcome = await applyPatchToolEntry.handler({ patch, semantic }, context);
  assert.equal(isToolHandlerFailure(outcome), true);
  assert.equal(await readFile(path, "utf8"), "export function oldName() {}\n");
});

test("ApplyPatch preflight guarantees zero disk writes if any file is unread, stale, or fails hunk matching", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-apply-patch-atomic-"));
  try {
    const readOkPath = join(dir, "read-ok.ts");
    const unreadPath = join(dir, "unread.ts");
    const ghostAddPath = join(dir, "should-never-exist.ts");
    await writeFile(readOkPath, "export const x = 1;\n", "utf8");
    await writeFile(unreadPath, "export const secret = 2;\n", "utf8");

    const fsMutations: string[] = [];
    const fsPort = createRealFsPort((p) => fsMutations.push(p));
    const readState: ReadFileStateMap = new Map();
    await seedReadState(readState, readOkPath);

    // Case 1: 3rd operation deletes unread.ts -> entire batch must abort with 0 disk writes
    const unreadResult = await applyPatchToolEntry.handler(
      {
        patch: [
          "*** Begin Patch",
          "*** Add File: should-never-exist.ts",
          "+export const bad = 1;",
          "*** Update File: read-ok.ts",
          "@@",
          "-export const x = 1;",
          "+export const x = 99;",
          "*** Delete File: unread.ts",
          "*** End Patch",
        ].join("\n"),
      },
      createExecContext(dir, fsPort, readState, []),
    );
    assert.equal(isToolHandlerFailure(unreadResult), true);
    assert.equal(fsMutations.length, 0);
    await assert.rejects(() => stat(ghostAddPath), /ENOENT/);
    assert.equal(await readFile(readOkPath, "utf8"), "export const x = 1;\n");
    assert.equal(await readFile(unreadPath, "utf8"), "export const secret = 2;\n");

    // Case 2: 2nd operation has a mismatched hunk -> entire batch must abort with 0 disk writes
    const mismatchResult = await applyPatchToolEntry.handler(
      {
        patch: [
          "*** Begin Patch",
          "*** Add File: should-never-exist.ts",
          "+export const bad = 1;",
          "*** Update File: read-ok.ts",
          "@@",
          "-export const x = 9999;",
          "+export const x = 2;",
          "*** End Patch",
        ].join("\n"),
      },
      createExecContext(dir, fsPort, readState, []),
    );
    assert.equal(isToolHandlerFailure(mismatchResult), true);
    assert.equal(fsMutations.length, 0);
    await assert.rejects(() => stat(ghostAddPath), /ENOENT/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("ApplyPatch integrates with builtInTools, PROJECT_NATIVE_TOOLS, READ_ONLY_MUTATING_TOOLS, and subagent writable_paths", async () => {
  assert.equal(
    builtInTools.some((entry) => entry.metadata.name === APPLY_PATCH_TOOL_NAME),
    true,
  );
  assert.equal(PROJECT_NATIVE_TOOLS.has(APPLY_PATCH_TOOL_NAME), true);
  assert.equal(
    (READ_ONLY_MUTATING_TOOLS as readonly string[]).includes(APPLY_PATCH_TOOL_NAME),
    true,
  );

  const dir = await mkdtemp(join(tmpdir(), "lcode-apply-patch-scope-"));
  try {
    const allowedDir = join(dir, "packages", "a");
    const admission = wrapToolOperationAdmissionWithWriteScope(undefined, {
      agentId: "agent-a",
      workspaceRoot: dir,
      writablePaths: [allowedDir],
    });

    // Allowed when both source and move destination stay inside writable_paths
    await admission.acquire({
      readOnly: false,
      sideEffectScope: "workspace",
      toolCallId: createToolCallId(),
      toolInput: {
        patch: [
          "*** Begin Patch",
          "*** Update File: packages/a/old.ts",
          "*** Move to: packages/a/new.ts",
          "@@",
          "-a",
          "+b",
          "*** End Patch",
        ].join("\n"),
      },
      toolName: APPLY_PATCH_TOOL_NAME,
      workingDirectory: dir,
      workspaceRoot: dir,
    });

    // Blocked when Move to escapes writable_paths into packages/b!
    await assert.rejects(
      () =>
        admission.acquire({
          readOnly: false,
          sideEffectScope: "workspace",
          toolCallId: createToolCallId(),
          toolInput: {
            patch: [
              "*** Begin Patch",
              "*** Update File: packages/a/old.ts",
              "*** Move to: packages/b/escaped.ts",
              "@@",
              "-a",
              "+b",
              "*** End Patch",
            ].join("\n"),
          },
          toolName: APPLY_PATCH_TOOL_NAME,
          workingDirectory: dir,
          workspaceRoot: dir,
        }),
      (err: { context?: { code?: string } }) =>
        err?.context?.code === AgentErrorCode.WRITE_SCOPE_CONFLICT,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
