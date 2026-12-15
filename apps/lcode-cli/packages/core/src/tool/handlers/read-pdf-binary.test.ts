import assert from "node:assert/strict";
import test from "node:test";
import { join, resolve } from "node:path";
import {
  CoreErrorType,
  EditErrorCode,
  ReadErrorCode,
  createFileSystemError,
  isCoreError,
  type FileSystemPort,
  type ImageProcessorPort,
  type PdfDocumentPort,
  type ReadPartsOutput,
} from "@lcode/contracts";
import type { ToolExecutionContext, ToolHandlerFailure } from "../types.js";
import { readToolEntry } from "./read.js";
import { editToolEntry } from "./edit.js";
import { applyPatchToolEntry } from "./apply-patch.js";
import { outlineToolEntry } from "./outline.js";
import { writeToolEntry } from "./write.js";

const ROOT = resolve("pdf-binary-fixture");

function createContext(overrides: Partial<ToolExecutionContext> = {}): ToolExecutionContext {
  return {
    toolCallId: "fixture-call",
    sessionId: "fixture-session",
    traceId: "fixture-trace",
    workingDirectory: ROOT,
    workspaceRoot: ROOT,
    runtimeScope: "main",
    readFileState: new Map(),
    ...overrides,
  } as ToolExecutionContext;
}

test("vision-only model (supportsPdf=false, supportsImage=true) exposes PDF pages contract and renders page images", async () => {
  const visionModel = {
    properties: { inputFormat: { supportsImage: true, supportsPdf: false, supportsVideo: false } },
  } as ToolExecutionContext["model"];

  const contract = readToolEntry.resolveModelContract?.({ model: visionModel });
  assert.ok(contract?.description.includes("rendered page images"));
  assert.ok(
    contract?.inputSchema &&
      "properties" in contract.inputSchema &&
      typeof contract.inputSchema.properties === "object" &&
      contract.inputSchema.properties !== null &&
      "pages" in contract.inputSchema.properties,
  );
  assert.ok(
    readToolEntry.resolveTimeoutBudgetMs?.(
      { file_path: join(ROOT, "manual.pdf"), pages: "1-2" },
      { model: visionModel },
    ),
  );

  let textReadCalled = false;
  const pdfPath = join(ROOT, "manual.pdf");
  const context = createContext({
    model: visionModel,
    fileSystemPort: {
      stat: async () => ({ path: pdfPath, kind: "file", sizeBytes: 4096, mtimeMs: 1 }),
      readTextFileRange: async () => {
        textReadCalled = true;
        throw createFileSystemError({ code: "unsupported", message: "binary" });
      },
    } as unknown as FileSystemPort,
    pdfDocumentPort: {
      getPageCount: async () => 12,
      renderPages: async () => [
        { pageNumber: 1, mediaType: "image/jpeg", data: Uint8Array.from([1, 2, 3]) },
      ],
    } as PdfDocumentPort,
    imageProcessorPort: {
      prepareForModel: async (req) => ({
        data: req.data,
        mediaType: req.mediaType,
        originalWidth: 800,
        originalHeight: 600,
        width: 800,
        height: 600,
        resized: false,
        compressed: false,
        transformedSizeBytes: req.data.byteLength,
        strategy: "none",
      }),
    } as ImageProcessorPort,
  });

  // 1. 不带 pages 时返回结构化引导（附页数），绝不跌入文本读取抛裸异常。
  const withoutPages = (await readToolEntry.handler(
    { file_path: pdfPath },
    context,
  )) as ToolHandlerFailure;
  assert.equal(textReadCalled, false);
  assert.equal(withoutPages.result, false);
  assert.equal(withoutPages.errorCode, ReadErrorCode.PDF_NATIVE_UNSUPPORTED);
  assert.match(withoutPages.message, /12 page\(s\)/);
  assert.match(withoutPages.message, /pages: "1-5"/);

  // 2. 带 pages 时渲染为图片块。
  const withPages = (await readToolEntry.handler(
    { file_path: pdfPath, pages: "1" },
    context,
  )) as ReadPartsOutput;
  assert.equal(withPages.type, "parts");
  assert.equal(withPages.numParts, 1);
  assert.equal(withPages.pages[0]?.type, "image");
});

test("text-only model (supportsPdf=false, supportsImage=false) returns structured PDF_MODEL_UNSUPPORTED without text fallback", async () => {
  const textOnlyModel = {
    properties: { inputFormat: { supportsImage: false, supportsPdf: false, supportsVideo: false } },
  } as ToolExecutionContext["model"];
  const pdfPath = join(ROOT, "spec.pdf");
  const context = createContext({
    model: textOnlyModel,
    fileSystemPort: {
      stat: async () => ({ path: pdfPath, kind: "file", sizeBytes: 1024, mtimeMs: 1 }),
    } as unknown as FileSystemPort,
  });

  const result = (await readToolEntry.handler(
    { file_path: pdfPath },
    context,
  )) as ToolHandlerFailure;
  assert.equal(result.result, false);
  assert.equal(result.errorCode, ReadErrorCode.PDF_MODEL_UNSUPPORTED);
  assert.match(result.message, /does not support PDF or image input/i);
});

test("Read, Edit, ApplyPatch, Outline, and Write normalize FileSystemPortError(unsupported) on binary files", async () => {
  const binaryPath = join(ROOT, "manual.chm");
  const unsupportedError = () =>
    createFileSystemError({
      code: "unsupported",
      message: `Unsupported or binary text encoding: ${binaryPath}`,
    });
  const fsPort = {
    stat: async () => ({ path: binaryPath, kind: "file", sizeBytes: 2048, mtimeMs: 1 }),
    readTextFileRange: async () => {
      throw unsupportedError();
    },
    readTextFile: async () => {
      throw unsupportedError();
    },
  } as unknown as FileSystemPort;
  const context = createContext({ fileSystemPort: fsPort });

  await assert.rejects(
    readToolEntry.handler({ file_path: binaryPath }, context),
    (error: unknown) => {
      assert.ok(isCoreError(error));
      assert.equal(error.type, CoreErrorType.ToolExecutionFailed);
      assert.equal(error.recoverable, true);
      assert.equal(error.context?.code, "read_unsupported_binary_file");
      return true;
    },
  );

  await assert.rejects(
    editToolEntry.handler({ file_path: binaryPath, old_string: "a", new_string: "b" }, context),
    (error: unknown) => {
      assert.ok(isCoreError(error));
      assert.equal(error.type, CoreErrorType.ToolExecutionFailed);
      assert.equal(error.recoverable, true);
      assert.equal(error.context?.code, "edit_unsupported_binary_file");
      return true;
    },
  );

  const patchResult = (await applyPatchToolEntry.handler(
    {
      patch: [
        "*** Begin Patch",
        "*** Update File: manual.chm",
        "@@",
        "-old",
        "+new",
        "*** End Patch",
      ].join("\n"),
    },
    context,
  )) as ToolHandlerFailure;
  assert.equal(patchResult.result, false);
  assert.equal(patchResult.errorCode, EditErrorCode.INVALID_PATH);
  assert.match(patchResult.message, /Cannot patch binary file/);

  await assert.rejects(
    outlineToolEntry.handler({ file_path: binaryPath }, context),
    (error: unknown) => {
      assert.ok(isCoreError(error));
      assert.equal(error.type, CoreErrorType.ToolExecutionFailed);
      assert.equal(error.recoverable, true);
      assert.equal(error.context?.code, "outline_unsupported_binary_file");
      return true;
    },
  );

  await assert.rejects(
    writeToolEntry.handler({ file_path: binaryPath, content: "overwrite" }, context),
    (error: unknown) => {
      assert.ok(isCoreError(error));
      assert.equal(error.type, CoreErrorType.ToolExecutionFailed);
      assert.equal(error.recoverable, true);
      assert.equal(error.context?.code, "write_unsupported_binary_file");
      return true;
    },
  );
});

test("explicit Read range exceeding token cap reports concrete smaller limit for multi-line and slice guidance for single minified line", async () => {
  const htmlPath = join(ROOT, "minified.html");
  const denseMultiLine = Array.from({ length: 100 }, (_, i) => `<div>${i}_${"a".repeat(1800)}</div>`).join(
    "\n",
  );
  const singleHugeLine = "<span>" + "b".repeat(150_000) + "</span>";

  const makeContext = (content: string) => {
    const lines = content.split("\n");
    return createContext({
      fileSystemPort: {
        stat: async () => ({
          path: htmlPath,
          kind: "file",
          sizeBytes: Buffer.byteLength(content),
          mtimeMs: 1,
        }),
        readTextFileRange: async (req: { offsetLine?: number; limitLines?: number }) => {
          const offset = req.offsetLine ?? 0;
          const selected = lines.slice(
            offset,
            req.limitLines === undefined ? undefined : offset + req.limitLines,
          );
          return {
            path: htmlPath,
            content: selected.join("\n"),
            encoding: "utf8",
            truncated: false,
            startLine: offset + 1,
            lineCount: selected.length,
            totalLines: lines.length,
            bytesRead: Buffer.byteLength(content),
            sizeBytes: Buffer.byteLength(content),
          };
        },
      } as unknown as FileSystemPort,
    });
  };

  await assert.rejects(
    readToolEntry.handler({ file_path: htmlPath, offset: 1, limit: 100 }, makeContext(denseMultiLine)),
    (error: unknown) => {
      assert.ok(isCoreError(error));
      assert.equal(error.context?.code, "read_output_too_many_tokens");
      assert.match(error.message, /Requested range \(lines 1-100/);
      assert.match(error.message, /Retry Read with a smaller limit/);
      return true;
    },
  );

  await assert.rejects(
    readToolEntry.handler({ file_path: htmlPath, offset: 1, limit: 1 }, makeContext(singleHugeLine)),
    (error: unknown) => {
      assert.ok(isCoreError(error));
      assert.equal(error.context?.code, "read_output_too_many_tokens");
      assert.match(error.message, /line 1 alone exceeds the token budget/i);
      assert.match(error.message, /Grep/);
      return true;
    },
  );
});
