import assert from "node:assert/strict";
import { mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { SessionId, ToolCallId } from "@lcode/contracts";
import { createNodeToolArtifactStore, NodeToolArtifactStore } from "./index.js";
import { createScopedArtifactLookup } from "./scoped-artifact-directory.js";

test("concurrent cold lookups enumerate each directory once, including legacy file names", async (t) => {
  const id = "tool-result-00000000-0000-0000-0000-000000000001";
  const list = t.mock.fn(async (directory: string) => [
    `${directory}-${id}.json`,
    "legacy-name.json",
  ]);
  const lookup = createScopedArtifactLookup(list);
  assert.deepEqual(
    await Promise.all([lookup("first", id), lookup("first", "legacy"), lookup("second", id)]),
    [`first-${id}.json`, "legacy-name.json", `second-${id}.json`],
  );
  assert.equal(list.mock.callCount(), 2);
});

test("a history read scope resolves concurrent files and discovers external additions and renames", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-history-artifacts-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new NodeToolArtifactStore({
    rootDir: root,
    imageCacheRootDir: root,
    videoCacheRootDir: root,
  });
  const request = {
    sessionId: "session" as SessionId,
    toolCallId: "call" as ToolCallId,
    toolName: "test",
  };
  const first = await store.writeToolResultArtifact({ ...request, content: "first" });
  const second = await store.writeToolResultArtifact({ ...request, content: "second" });
  const read = store.createScopedTextReader();
  assert.deepEqual(await Promise.all([read({ uri: first.uri }), read({ uri: second.uri })]), [
    "first",
    "second",
  ]);
  const third = await store.writeToolResultArtifact({ ...request, content: "third" });
  assert.equal(await read({ uri: third.uri }), "third");
  await rename(first.path!, join(root, "session", `renamed-${first.id}.json`));
  assert.equal(
    await read({ uri: first.uri.replace("lcode-artifact://", "zcode-artifact://") }),
    "first",
  );
});

test("artifact codecs preserve binary/text serialization and media singleflight ownership", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-artifact-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = createNodeToolArtifactStore({
    rootDir: join(directory, "artifacts"),
    imageCacheRootDir: join(directory, "images"),
    videoCacheRootDir: join(directory, "videos"),
  });
  assert.ok(store.writeToolResultBinaryArtifact);
  assert.ok(store.readToolResultBinaryArtifact);
  assert.ok(store.ensureMediaAttachmentPath);
  assert.ok(store.statToolResultArtifact);
  const sessionId = "fixture-session" as SessionId;
  const binary = await store.writeToolResultBinaryArtifact({
    sessionId,
    toolCallId: "call" as ToolCallId,
    toolName: "fixture",
    content: new Uint8Array([0, 255, 42]),
    contentType: "application/octet-stream",
    extension: ".xlsx",
  });
  const readBack = await store.readToolResultArtifact({ uri: binary.uri });
  assert.equal(readBack.contentType, "application/octet-stream");
  assert.equal(readBack.content, "AP8q");
  assert.deepEqual(
    (await store.readToolResultBinaryArtifact({ uri: binary.uri })).bytes,
    new Uint8Array([0, 255, 42]),
  );
  const text = await store.writeToolResultArtifact({
    sessionId,
    toolCallId: "text" as ToolCallId,
    toolName: "fixture",
    content: '{"ok":true}',
  });
  assert.equal((await store.readToolResultArtifact({ uri: text.uri })).content, '{"ok":true}');
  const legacy = text.uri.replace("lcode-artifact://", "zcode-artifact://");
  assert.equal((await store.readToolResultArtifact({ uri: legacy })).content, '{"ok":true}');
  assert.deepEqual(
    { ...(await store.statToolResultArtifact({ uri: legacy })), uri: text.uri },
    await store.statToolResultArtifact({ uri: text.uri }),
  );
  const legacyBinary = binary.uri.replace("lcode-artifact://", "zcode-artifact://");
  assert.deepEqual(
    (await store.readToolResultBinaryArtifact({ uri: legacyBinary })).bytes,
    new Uint8Array([0, 255, 42]),
  );
  assert.ok(text.uri.startsWith("lcode-artifact://"));
  const pdfBytes = Buffer.from("%PDF-fixture");
  const pdf = await store.writeToolResultArtifact({
    sessionId,
    toolCallId: "pdf" as ToolCallId,
    toolName: "fixture",
    content: `data:application/pdf;base64,${pdfBytes.toString("base64")}`,
  });
  const first = store.ensureMediaAttachmentPath({ uri: pdf.uri, mediaType: "application/pdf" });
  const second = store.ensureMediaAttachmentPath({ uri: pdf.uri, mediaType: "application/pdf" });
  assert.equal(first, second);
  const materialized = await first;
  assert.equal(materialized.status, "ready");
  if (materialized.status === "ready") {
    assert.deepEqual(await readFile(materialized.path), pdfBytes);
    assert.equal(materialized.path.startsWith(join(directory, "pdf-cache")), true);
  }
  await assert.rejects(
    store.readToolResultArtifact({ uri: "https://example.invalid/artifact" }),
    /Unsupported tool artifact URI/,
  );
  assert.equal(NodeToolArtifactStore.length, 1);
  assert.equal(createNodeToolArtifactStore.length, 1);
});

test("prompt uploads preserve MIME, raw bytes, byte ranges and legacy data URL readers", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "lcode-upload-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new NodeToolArtifactStore({
    rootDir: root,
    imageCacheRootDir: root,
    videoCacheRootDir: root,
  });
  const content = Buffer.from([0, 255, 65, 128, 42]);
  for (const mime of ["video/mp4", "application/vendor.test", "text/plain;charset=utf-8"]) {
    const artifact = await store.writePromptAttachment({
      sessionId: "session" as SessionId,
      mime,
      bytes: content,
    });
    assert.deepEqual(await readFile(artifact.path!), content);
    const uri = artifact.uri;
    assert.equal(
      (await store.readToolResultArtifact({ uri })).content,
      `data:${mime};base64,${content.toString("base64")}`,
    );
    assert.equal((await store.statToolResultArtifact({ uri })).bytes, content.length);
    assert.deepEqual(
      await store.readPromptAttachmentRange({ uri, offset: 1, limit: 2, maxBytes: 5 }),
      {
        bytes: content.subarray(1, 3),
        mediaType: mime,
        totalBytes: 5,
      },
    );
    await assert.rejects(
      store.readPromptAttachmentRange({ uri, offset: 0, limit: 1, maxBytes: 4 }),
      /previewTooLarge/,
    );
    await assert.rejects(
      store.readPromptAttachmentRange({ uri, offset: 6, limit: 1, maxBytes: 5 }),
      /previewRangeInvalid/,
    );
    if (mime === "video/mp4") {
      assert.deepEqual(await store.ensureMediaAttachmentPath({ uri, mediaType: mime }), {
        status: "ready",
        path: artifact.path,
      });
    }
  }
});
