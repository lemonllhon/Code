import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeToolArtifactStore } from "@lcode/adapters/storage";
import type { SessionId } from "@lcode/contracts";
import { test } from "node:test";
import { AttachmentUploadRegistry } from "./attachment-upload-registry.js";
import { attachmentBegin } from "./v4-gateway-attachments.js";
import { v4AttachmentBeginParamsSchema } from "@lcode/shared/lcode-protocol-v4";

const bytes = new TextEncoder().encode("pasted image");
const input = {
  connectionId: "desktop",
  draftId: "draft-1",
  uploadId: "upload-1",
  fileName: "image.png",
  mime: "image/png",
  totalBytes: bytes.length,
  totalChunks: 1,
  checksum: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
};
test("草稿附件无需会话：上传进度、幂等提交及 target 隔离", async () => {
  let writes = 0;
  const registry = new AttachmentUploadRegistry({
    now: () => 0,
    putSessionAttachment: async () => {
      throw new Error("must not create or resume session");
    },
    putDraftAttachment: async (draftId) => {
      writes++;
      return { ref: `artifact://${draftId}` };
    },
  });
  assert.equal(registry.begin(input).nextChunkIndex, 0);
  assert.equal(
    (
      await registry.chunk({
        ...input,
        chunkIndex: 0,
        dataBase64: Buffer.from(bytes).toString("base64"),
      })
    ).nextChunkIndex,
    1,
  );
  assert.deepEqual(await registry.commit(input), { ref: "artifact://draft-1" });
  assert.deepEqual(await registry.commit(input), { ref: "artifact://draft-1" });
  assert.equal(writes, 1);
  const { draftId: _, ...sessionInput } = input;
  assert.equal(registry.begin({ ...sessionInput, sessionId: input.draftId }).state, "staging");
});
test("草稿 begin 不调用 cold resume", async () => {
  const registry = new AttachmentUploadRegistry({
    now: () => 0,
    putSessionAttachment: async () => ({ ref: "unused" }),
    putDraftAttachment: async () => ({ ref: "draft" }),
  });
  let resumes = 0;
  const gateway = {
    attachmentUploads: registry,
    coldResume: {
      ensureResumed: async () => {
        resumes++;
      },
    },
    host: { putDraftAttachment: async () => ({ ref: "draft" }), sessionExists: () => false },
  };
  await attachmentBegin(gateway as unknown as Parameters<typeof attachmentBegin>[0], input);
  assert.equal(resumes, 0);
});

test("多片附件重传、取消与磁盘写失败后重试保留原字节", async () => {
  const data = Buffer.from([0, 255, 1, 9, 3]);
  const metadata = {
    ...input,
    totalBytes: data.length,
    totalChunks: 2,
    checksum: `sha256:${createHash("sha256").update(data).digest("hex")}`,
  };
  let attempts = 0;
  const registry = new AttachmentUploadRegistry({
    now: () => 0,
    putSessionAttachment: async () => {
      throw new Error("wrong target");
    },
    putDraftAttachment: async (_draft, upload) => {
      assert.deepEqual(Buffer.from(upload.bytes), data);
      if (++attempts === 1) throw new Error("ENOSPC");
      return { ref: "stored" };
    },
  });
  const first = { ...metadata, chunkIndex: 0, dataBase64: data.subarray(0, 2).toString("base64") };
  const last = { ...metadata, chunkIndex: 1, dataBase64: data.subarray(2).toString("base64") };
  registry.begin(metadata);
  await registry.chunk(first);
  assert.equal((await registry.chunk(first)).nextChunkIndex, 1);
  await assert.rejects(() => registry.chunk({ ...first, dataBase64: "AA==" }), /chunkConflict/);
  await registry.abort(metadata);
  await assert.rejects(() => registry.chunk(last), /uploadNotFound/);
  registry.begin(metadata);
  await registry.chunk(first);
  await registry.chunk(last);
  await assert.rejects(registry.commit(metadata), /ENOSPC/);
  assert.equal(registry.begin(metadata).nextChunkIndex, 2);
  assert.deepEqual(await registry.commit(metadata), { ref: "stored" });
  assert.deepEqual(await registry.commit(metadata), { ref: "stored" });
  assert.equal(attempts, 2);
});
test("上传 target 必须且只能选择 session 或 draft", () => {
  assert.equal(v4AttachmentBeginParamsSchema.safeParse(input).success, true);
  assert.equal(
    v4AttachmentBeginParamsSchema.safeParse({ ...input, sessionId: "session" }).success,
    false,
  );
  const { draftId: _, ...missing } = input;
  assert.equal(v4AttachmentBeginParamsSchema.safeParse(missing).success, false);
});

test("large draft writes each distinct chunk once, cancellation discards bytes and commit publishes atomically", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "prompt-stage-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new NodeToolArtifactStore({
    rootDir: root,
    imageCacheRootDir: root,
    videoCacheRootDir: root,
  });
  const part = Buffer.alloc(384 * 1024, 75);
  let chunkWrites = 0;
  const h = createHash("sha256");
  for (let i = 0; i < 3; i++) h.update(part);
  const begin = {
    ...input,
    totalChunks: 3,
    totalBytes: part.length * 3,
    checksum: `sha256:${h.digest("hex")}`,
  };
  const registry = new AttachmentUploadRegistry({
    now: Date.now,
    putSessionAttachment: async () => {
      throw Error("unexpected in-memory commit");
    },
    beginAttachmentStage: async (target, mime) => {
      const stage = await store.beginPromptAttachment(`draft-${target.draftId}` as SessionId, mime);
      return {
        ...stage,
        write: async (offset, bytes) => {
          chunkWrites++;
          await stage.write(offset, bytes);
        },
      };
    },
  });
  const write = (chunkIndex: number) =>
    registry.chunk({ ...begin, chunkIndex, dataBase64: part.toString("base64") });
  const stagedFiles = () => readdir(join(root, ".prompt-staging"));
  registry.begin(begin);
  await Promise.all([write(0), write(0)]);
  assert.equal(chunkWrites, 1);
  assert.equal((await stagedFiles()).length, 1);
  await registry.abort(begin);
  assert.deepEqual(await stagedFiles(), []);
  registry.begin(begin);
  for (let i = 0; i < 3; i++) await write(i);
  const { ref } = await registry.commit(begin);
  assert.deepEqual(await stagedFiles(), []);
  const artifact = await store.statToolResultArtifact({ uri: ref });
  assert.deepEqual(await readFile(artifact.path!), Buffer.concat([part, part, part]));
  assert.deepEqual(await registry.commit(begin), { ref });
});
