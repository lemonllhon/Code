import assert from "node:assert/strict";
import { resolve, join } from "node:path";
import type { FileSystemPort, FileSystemWriteTextRequest } from "@lcode/contracts";

export function recoveryFile(initial = "alpha\nbeta\n", name = "source.ts") {
  const root = resolve("edit-recovery-fixture");
  const file = join(root, name);
  let text = initial;
  let revision = { id: "initial", mtimeMs: 10, sizeBytes: Buffer.byteLength(text) };
  const writes: FileSystemWriteTextRequest[] = [];
  let reads = 0;
  const port = {
    stat: async () => ({ path: file, kind: "file", sizeBytes: revision.sizeBytes, revision }),
    readTextFile: async () => ({
      path: file,
      content: text,
      encoding: "utf8",
      lineEndings: "LF",
      bytesRead: revision.sizeBytes,
      sizeBytes: revision.sizeBytes,
      truncated: false,
      revision,
    }),
    readTextFileRange: async (request) => {
      reads++;
      const lines = text.split("\n");
      const start = request.offsetLine ?? 0;
      const selected = lines.slice(
        start,
        request.limitLines ? start + request.limitLines : undefined,
      );
      return {
        path: file,
        content: selected.join("\n"),
        encoding: "utf8",
        truncated: false,
        startLine: start + 1,
        lineCount: selected.length,
        totalLines: lines.length,
        bytesRead: revision.sizeBytes,
        sizeBytes: revision.sizeBytes,
        revision,
      };
    },
    writeTextFile: async (request) => {
      assert.equal(request.expectedRevision?.id, revision.id);
      writes.push(request);
      text = request.content;
      revision = { id: "updated", mtimeMs: 20, sizeBytes: Buffer.byteLength(text) };
      return { path: file, bytesWritten: revision.sizeBytes, revision };
    },
  } satisfies Partial<FileSystemPort>;
  return {
    root,
    file,
    port: port as unknown as FileSystemPort,
    writes,
    reads: () => reads,
    text: () => text,
    externalSameStat: () => {
      text = text.replace("alpha", "omega");
    },
  };
}
