import type { PromptAttachmentStage } from "@lcode/contracts";
import { createHash } from "node:crypto";
import {
  PROTOCOL_V4_LIMITS,
  type V4AttachmentBeginParams,
  type V4AttachmentBeginResult,
  type V4AttachmentChunkParams,
  type V4AttachmentChunkResult,
  type V4AttachmentCommitParams,
  type V4AttachmentCommitResult,
} from "@lcode/shared/lcode-protocol-v4";

interface UploadMetadata {
  fileName: string;
  mime: string;
  totalBytes: number;
  totalChunks: number;
  checksum: string;
}

interface StagedUpload {
  key: string;
  connectionId: string;
  sessionId?: string;
  draftId?: string;
  uploadId: string;
  metadata: UploadMetadata;
  buffer: ArrayBuffer;
  chunkDigests: string[];
  hash: ReturnType<typeof createHash>;
  stage?: PromptAttachmentStage | null;
  writing?: { digest: string; done: Promise<V4AttachmentChunkResult> };
  chargedBytes: number;
  receivedBytes: number;
  expiresAt: number;
  commitPromise: Promise<V4AttachmentCommitResult> | null;
}

interface CommittedUpload {
  connectionId: string;
  sessionId?: string;
  draftId?: string;
  uploadId: string;
  metadata: UploadMetadata;
  nextChunkIndex: number;
  ref: string;
  expiresAt: number;
}

interface AttachmentUploadRegistryOptions {
  now: () => number;
  beginAttachmentStage?(
    target: { sessionId?: string; draftId?: string },
    mime: string,
  ): Promise<PromptAttachmentStage | null>;
  onCleanupError?(error: Error): void;
  putDraftAttachment?: AttachmentUploadRegistryOptions["putSessionAttachment"];
  putSessionAttachment: (
    sessionId: string,
    input: { fileName: string; mime: string; bytes: Uint8Array },
  ) => Promise<{ ref: string }>;
}

function uploadKey(params: {
  connectionId: string;
  sessionId?: string;
  draftId?: string;
  uploadId: string;
}): string {
  return JSON.stringify([
    params.connectionId,
    params.draftId ? "draft" : "session",
    params.draftId ?? params.sessionId,
    params.uploadId,
  ]);
}

function metadataOf(params: V4AttachmentBeginParams): UploadMetadata {
  return {
    fileName: params.fileName,
    mime: params.mime,
    totalBytes: params.totalBytes,
    totalChunks: params.totalChunks,
    checksum: params.checksum,
  };
}

function sameMetadata(left: UploadMetadata, right: UploadMetadata): boolean {
  return (
    left.fileName === right.fileName &&
    left.mime === right.mime &&
    left.totalBytes === right.totalBytes &&
    left.totalChunks === right.totalChunks &&
    left.checksum === right.checksum
  );
}

const DISK_STAGE_THRESHOLD_BYTES = 1024 * 1024;

/**
 * CLI 进程内 attachment staging 权威表。
 *
 * 旧 attachment/put 会把 20MiB bytes 扩成约 26.7MiB NDJSON 单行，mobile
 * 外层再膨胀一次。这里逐片解码后计账，只有 commit 校验完整事实才落 artifact。
 */
export class AttachmentUploadRegistry {
  private readonly staged = new Map<string, StagedUpload>();
  private readonly committed = new Map<string, CommittedUpload>();
  private stagedBytes = 0;
  private readonly cleanups = new Set<Promise<void>>();

  constructor(private readonly options: AttachmentUploadRegistryOptions) {}

  hasRetainedUploads(): boolean {
    return this.staged.size > 0 || this.committed.size > 0 || this.cleanups.size > 0;
  }

  begin(params: V4AttachmentBeginParams): V4AttachmentBeginResult {
    this.pruneExpired();
    const key = uploadKey(params);
    const metadata = metadataOf(params);
    const committed = this.committed.get(key);
    if (committed) {
      if (!sameMetadata(committed.metadata, metadata)) {
        throw new Error("fault.attachment.beginConflict");
      }
      return {
        uploadId: params.uploadId,
        state: "committed",
        nextChunkIndex: committed.nextChunkIndex,
        ref: committed.ref,
      };
    }
    const existing = this.staged.get(key);
    if (existing) {
      if (!sameMetadata(existing.metadata, metadata)) {
        throw new Error("fault.attachment.beginConflict");
      }
      existing.expiresAt = this.options.now() + PROTOCOL_V4_LIMITS.attachmentUploadTtlMs;
      return {
        uploadId: params.uploadId,
        state: "staging",
        nextChunkIndex: existing.chunkDigests.length,
      };
    }
    if (this.staged.size >= PROTOCOL_V4_LIMITS.attachmentUploadMaxConcurrent) {
      throw new Error("fault.attachment.tooManyUploads");
    }
    if (
      params.totalChunks > 0 &&
      params.totalBytes > params.totalChunks * PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes
    ) {
      throw new Error("fault.attachment.chunkCountInsufficient");
    }
    this.staged.set(key, {
      key,
      connectionId: params.connectionId,
      sessionId: params.sessionId,
      draftId: params.draftId,
      uploadId: params.uploadId,
      metadata,
      buffer: new ArrayBuffer(0, { maxByteLength: metadata.totalBytes }),
      chunkDigests: [],
      hash: createHash("sha256"),
      receivedBytes: 0,
      chargedBytes: 0,
      expiresAt: this.options.now() + PROTOCOL_V4_LIMITS.attachmentUploadTtlMs,
      commitPromise: null,
    });
    return { uploadId: params.uploadId, state: "staging", nextChunkIndex: 0 };
  }

  async chunk(params: V4AttachmentChunkParams): Promise<V4AttachmentChunkResult> {
    this.pruneExpired();
    const key = uploadKey(params);
    const upload = this.staged.get(key);
    if (!upload) throw new Error("fault.attachment.uploadNotFound");
    if (upload.commitPromise) throw new Error("fault.attachment.commitInProgress");
    const bytes = Buffer.from(params.dataBase64, "base64");
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (params.chunkIndex < upload.chunkDigests.length) {
      if (upload.chunkDigests[params.chunkIndex] !== digest)
        throw new Error("fault.attachment.chunkConflict");
      return { uploadId: params.uploadId, nextChunkIndex: upload.chunkDigests.length };
    }
    if (params.chunkIndex > upload.chunkDigests.length)
      throw new Error("fault.attachment.chunkGap");
    if (upload.writing) {
      if (upload.writing.digest !== digest) throw new Error("fault.attachment.chunkConflict");
      return upload.writing.done;
    }
    if (params.chunkIndex >= upload.metadata.totalChunks) {
      throw new Error("fault.attachment.tooManyChunks");
    }
    if (bytes.byteLength === 0) throw new Error("fault.attachment.emptyChunk");
    if (upload.receivedBytes + bytes.byteLength > upload.metadata.totalBytes) {
      throw new Error("fault.attachment.totalBytesExceeded");
    }
    if (this.stagedBytes + bytes.byteLength > PROTOCOL_V4_LIMITS.attachmentUploadMaxStagedBytes) {
      throw new Error("fault.attachment.stagingCapacityExceeded");
    }
    this.stagedBytes += bytes.byteLength;
    upload.chargedBytes += bytes.byteLength;
    const done = this.writeChunk(upload, bytes, digest);
    upload.writing = { digest, done };
    try {
      return await done;
    } catch (error) {
      if (this.staged.get(key) === upload) {
        this.stagedBytes -= bytes.byteLength;
        upload.chargedBytes -= bytes.byteLength;
      }
      throw error;
    } finally {
      upload.writing = undefined;
    }
  }

  private async writeChunk(
    upload: StagedUpload,
    bytes: Buffer,
    digest: string,
  ): Promise<V4AttachmentChunkResult> {
    if (
      upload.metadata.totalBytes > DISK_STAGE_THRESHOLD_BYTES &&
      upload.stage === undefined &&
      this.options.beginAttachmentStage
    ) {
      upload.stage = await this.options.beginAttachmentStage(
        { sessionId: upload.sessionId, draftId: upload.draftId },
        upload.metadata.mime,
      );
    }
    if (upload.stage) {
      await upload.stage.write(upload.receivedBytes, bytes);
    } else {
      upload.buffer.resize(upload.receivedBytes + bytes.length);
      new Uint8Array(upload.buffer, upload.receivedBytes, bytes.length).set(bytes);
    }
    if (this.staged.get(upload.key) !== upload) throw new Error("fault.attachment.uploadNotFound");
    upload.hash.update(bytes);
    upload.receivedBytes += bytes.byteLength;
    upload.chunkDigests.push(digest);
    upload.expiresAt = this.options.now() + PROTOCOL_V4_LIMITS.attachmentUploadTtlMs;
    return { uploadId: upload.uploadId, nextChunkIndex: upload.chunkDigests.length };
  }

  async commit(params: V4AttachmentCommitParams): Promise<V4AttachmentCommitResult> {
    this.pruneExpired();
    const key = uploadKey(params);
    const committed = this.committed.get(key);
    if (committed) return { ref: committed.ref };
    const upload = this.staged.get(key);
    if (!upload) throw new Error("fault.attachment.uploadNotFound");
    if (upload.commitPromise) return upload.commitPromise;
    const promise = upload.writing
      ? upload.writing.done.then(() => this.commitStaged(upload))
      : this.commitStaged(upload);
    upload.commitPromise = promise;
    try {
      return await promise;
    } catch (error) {
      if (this.staged.get(key) === upload) upload.commitPromise = null;
      throw error;
    }
  }

  async abort(params: V4AttachmentCommitParams): Promise<void> {
    this.pruneExpired();
    const key = uploadKey(params);
    const upload = this.staged.get(key);
    if (upload?.commitPromise) {
      await upload.commitPromise;
      return;
    }
    await this.deleteStaged(key);
  }

  clearConnection(connectionId: string): void {
    this.clearWhere((upload) => upload.connectionId === connectionId);
    for (const [key, upload] of this.committed) {
      if (upload.connectionId === connectionId) this.committed.delete(key);
    }
  }

  clearSession(sessionId: string): void {
    this.clearWhere((upload) => upload.sessionId === sessionId);
    for (const [key, upload] of this.committed) {
      if (upload.sessionId === sessionId) this.committed.delete(key);
    }
  }

  clear(): void {
    this.clearWhere(() => true);
    this.committed.clear();
  }

  pruneExpired(): void {
    const now = this.options.now();
    this.clearWhere((upload) => upload.expiresAt <= now && upload.commitPromise === null);
    for (const [key, upload] of this.committed) {
      if (upload.expiresAt <= now) this.committed.delete(key);
    }
  }

  private async commitStaged(upload: StagedUpload): Promise<V4AttachmentCommitResult> {
    if (
      upload.chunkDigests.length !== upload.metadata.totalChunks ||
      upload.receivedBytes !== upload.metadata.totalBytes
    ) {
      throw new Error("fault.attachment.uploadIncomplete");
    }
    if (`sha256:${upload.hash.copy().digest("hex")}` !== upload.metadata.checksum) {
      throw new Error("fault.attachment.checksumMismatch");
    }
    const { ref } = upload.stage ? await upload.stage.publish() : await this.putBuffered(upload);
    // 断连会在写入期间清理本代；迟到结果不能覆盖同 key 已经重建的事务。
    if (this.staged.get(upload.key) !== upload) return { ref };
    this.staged.delete(upload.key);
    this.stagedBytes -= upload.chargedBytes;
    this.committed.set(upload.key, {
      connectionId: upload.connectionId,
      sessionId: upload.sessionId,
      draftId: upload.draftId,
      uploadId: upload.uploadId,
      metadata: upload.metadata,
      nextChunkIndex: upload.chunkDigests.length,
      ref,
      expiresAt: this.options.now() + PROTOCOL_V4_LIMITS.attachmentUploadTtlMs,
    });
    return { ref };
  }

  private async putBuffered(upload: StagedUpload) {
    const put = upload.draftId
      ? this.options.putDraftAttachment
      : this.options.putSessionAttachment;
    const targetId = upload.draftId ?? upload.sessionId;
    if (!put || !targetId) throw new Error("fault.attachment.putUnsupported");
    return put(targetId, {
      fileName: upload.metadata.fileName,
      mime: upload.metadata.mime,
      bytes: new Uint8Array(upload.buffer),
    });
  }

  private deleteStaged(key: string): Promise<void> | undefined {
    const upload = this.staged.get(key);
    if (!upload) return;
    this.staged.delete(key);
    this.stagedBytes -= upload.chargedBytes;
    // 断连可能与分片写入/原子发布并发。先移除可寻址状态，等当前文件操作完成再关闭句柄。
    const cleanup = (async () => {
      await (upload.commitPromise ?? upload.writing?.done)?.catch(() => undefined);
      await upload.stage?.discard();
    })();
    this.cleanups.add(cleanup);
    void cleanup
      .catch((error: Error) => this.options.onCleanupError?.(error))
      .finally(() => this.cleanups.delete(cleanup));
    return cleanup;
  }

  private clearWhere(predicate: (upload: StagedUpload) => boolean): void {
    for (const [key, upload] of this.staged) {
      if (predicate(upload)) this.deleteStaged(key);
    }
  }
}
