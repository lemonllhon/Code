import { BufferWriter, serialize } from "@lcode/rpc";
import { ServiceChannels } from "@lcode/shared";
import {
  PROTOCOL_V4_LIMITS,
  v4AttachmentPutParamsSchema,
  type V4AttachmentBeginResult,
  type V4AttachmentChunkResult,
  type V4AttachmentPutParams,
  type V4AttachmentPutResult,
} from "@lcode/shared/lcode-protocol-v4";
import type {
  LCodeAgentAttachmentBeginParams,
  LCodeAgentAttachmentChunkParams,
  LCodeAgentAttachmentTerminalParams,
} from "@lcode/services";
import { logger } from "@/shared/lib/logger.js";

/** 384KiB 可被 3 整除，除末片外 base64 不含 padding；同时为两层 envelope 留足空间。 */
const ATTACHMENT_UPLOAD_CHUNK_BYTES = 384 * 1024;

interface AttachmentUploadAgent {
  attachmentBeginV4(params: LCodeAgentAttachmentBeginParams): Promise<V4AttachmentBeginResult>;
  attachmentChunkV4(params: LCodeAgentAttachmentChunkParams): Promise<V4AttachmentChunkResult>;
  attachmentCommitV4(params: LCodeAgentAttachmentTerminalParams): Promise<V4AttachmentPutResult>;
  attachmentAbortV4(params: LCodeAgentAttachmentTerminalParams): Promise<void>;
}

interface AttachmentUploadWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
}

interface AttachmentUploadProgress {
  phase: "uploading" | "committing";
  uploadedBytes: number;
  totalBytes: number;
}

export interface AttachmentUploadOptions {
  signal?: AbortSignal;
  onProgress?: (progress: AttachmentUploadProgress) => void;
}

export type AttachmentUploadInput =
  | V4AttachmentPutParams
  | (Omit<V4AttachmentPutParams, "dataBase64"> & { blob: Blob });

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error("Attachment upload canceled");
  error.name = "AbortError";
  throw error;
}

function decodedBase64ByteLength(dataBase64: string): number {
  if (dataBase64.length === 0) return 0;
  if (dataBase64.length % 4 !== 0) throw new Error("proto.invalidBase64");
  const padding = dataBase64.endsWith("==") ? 2 : dataBase64.endsWith("=") ? 1 : 0;
  const contentLength = dataBase64.length - padding;
  for (let index = 0; index < contentLength; index += 1) {
    const code = dataBase64.charCodeAt(index);
    const valid =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 43 ||
      code === 47;
    if (!valid) throw new Error("proto.invalidBase64");
  }
  for (let index = contentLength; index < dataBase64.length; index += 1) {
    if (dataBase64.charCodeAt(index) !== 61) throw new Error("proto.invalidBase64");
  }
  return (dataBase64.length / 4) * 3 - padding;
}

function base64Slice(input: V4AttachmentPutParams, index: number): string {
  const length = (ATTACHMENT_UPLOAD_CHUNK_BYTES / 3) * 4;
  return input.dataBase64.slice(index * length, (index + 1) * length);
}

async function readChunk(
  input: AttachmentUploadInput,
  index: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if ("blob" in input) {
    const start = index * ATTACHMENT_UPLOAD_CHUNK_BYTES;
    return new Uint8Array(
      await input.blob.slice(start, start + ATTACHMENT_UPLOAD_CHUNK_BYTES).arrayBuffer(),
    );
  }
  const binary = atob(base64Slice(input, index));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function checksum(
  input: AttachmentUploadInput,
  chunks: number,
  signal?: AbortSignal,
): Promise<string> {
  // begin 需要整件校验和；大文件按片读取，避免校验阶段另建连续的整件缓冲区。
  let digest: Uint8Array;
  if (chunks === 1 && globalThis.crypto?.subtle) {
    digest = new Uint8Array(
      await globalThis.crypto.subtle.digest("SHA-256", await readChunk(input, 0)),
    );
  } else {
    const { sha256 } = await import("@noble/hashes/sha2.js");
    const hash = sha256.create();
    try {
      for (let index = 0; index < chunks; index++) {
        throwIfAborted(signal);
        hash.update(await readChunk(input, index));
      }
      digest = hash.digest();
    } finally {
      hash.destroy();
    }
  }
  return `sha256:${Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join("")}`;
}

async function encodedChunk(input: AttachmentUploadInput, index: number): Promise<string> {
  if ("dataBase64" in input) return base64Slice(input, index);
  const bytes = await readChunk(input, index);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function createUploadId(): string {
  if (typeof globalThis.crypto.randomUUID === "function") {
    return `upload-${globalThis.crypto.randomUUID()}`;
  }
  const words = globalThis.crypto.getRandomValues(new Uint32Array(4));
  return `upload-${[...words].map((word) => word.toString(16).padStart(8, "0")).join("")}`;
}

/** 用 production ChannelClient 相同的 serializer 计量完整 method+args physical request。 */
function measureAttachmentChannelRequestBytes(method: string, params: unknown): number {
  const writer = new BufferWriter();
  // RequestType.Promise=100；max int id 比正常短生命周期 request id 更保守。
  serialize(writer, [100, 2_147_483_647, ServiceChannels.LCodeAgent, method]);
  serialize(writer, [params]);
  return writer.buffer.byteLength;
}

function assertAttachmentChannelRequest(method: string, params: unknown): void {
  if (measureAttachmentChannelRequestBytes(method, params) > PROTOCOL_V4_LIMITS.maxFrameBytes) {
    throw new Error("proto.frameTooLarge");
  }
}

export async function uploadAttachmentTransaction(
  agent: AttachmentUploadAgent,
  workspace: AttachmentUploadWorkspace,
  input: AttachmentUploadInput,
  options: AttachmentUploadOptions = {},
): Promise<V4AttachmentPutResult> {
  throwIfAborted(options.signal);
  if ("dataBase64" in input) v4AttachmentPutParamsSchema.parse(input);
  const decodedBytes =
    "blob" in input ? input.blob.size : decodedBase64ByteLength(input.dataBase64);
  if (decodedBytes === 0) throw new Error("fault.attachment.emptyChunk");
  if (decodedBytes > PROTOCOL_V4_LIMITS.attachmentMaxBytes) {
    throw new Error("proto.payloadTooLarge");
  }
  const uploadId = createUploadId();
  const common = {
    ...workspace,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.draftId ? { draftId: input.draftId } : {}),
    uploadId,
  };
  const totalChunks = Math.ceil(decodedBytes / ATTACHMENT_UPLOAD_CHUNK_BYTES);
  const beginParams: LCodeAgentAttachmentBeginParams = {
    ...common,
    fileName: input.fileName,
    mime: input.mime,
    totalBytes: decodedBytes,
    totalChunks,
    checksum: await checksum(input, totalChunks, options.signal),
  };
  assertAttachmentChannelRequest("attachmentBeginV4", beginParams);

  let began = false;
  try {
    throwIfAborted(options.signal);
    const begin = await agent.attachmentBeginV4(beginParams);
    began = true;
    if (begin.state === "committed") {
      options.onProgress?.({
        phase: "committing",
        uploadedBytes: decodedBytes,
        totalBytes: decodedBytes,
      });
      return { ref: begin.ref };
    }
    if (begin.nextChunkIndex > totalChunks) {
      throw new Error("fault.attachment.invalidServerProgress");
    }
    options.onProgress?.({
      phase: "uploading",
      uploadedBytes: Math.min(begin.nextChunkIndex * ATTACHMENT_UPLOAD_CHUNK_BYTES, decodedBytes),
      totalBytes: decodedBytes,
    });
    for (let chunkIndex = begin.nextChunkIndex; chunkIndex < totalChunks; chunkIndex += 1) {
      throwIfAborted(options.signal);
      const chunkParams: LCodeAgentAttachmentChunkParams = {
        ...common,
        chunkIndex,
        dataBase64: await encodedChunk(input, chunkIndex),
      };
      throwIfAborted(options.signal);
      assertAttachmentChannelRequest("attachmentChunkV4", chunkParams);
      const result = await agent.attachmentChunkV4(chunkParams);
      if (result.nextChunkIndex !== chunkIndex + 1) {
        throw new Error("fault.attachment.invalidServerProgress");
      }
      options.onProgress?.({
        phase: "uploading",
        uploadedBytes: Math.min((chunkIndex + 1) * ATTACHMENT_UPLOAD_CHUNK_BYTES, decodedBytes),
        totalBytes: decodedBytes,
      });
    }
    throwIfAborted(options.signal);
    options.onProgress?.({
      phase: "committing",
      uploadedBytes: decodedBytes,
      totalBytes: decodedBytes,
    });
    const terminal = common satisfies LCodeAgentAttachmentTerminalParams;
    assertAttachmentChannelRequest("attachmentCommitV4", terminal);
    return await agent.attachmentCommitV4(terminal);
  } catch (error) {
    if (began) {
      try {
        await agent.attachmentAbortV4(common);
      } catch (abortError) {
        logger.warn("[v4-attachment] failed to abort upload transaction", abortError);
      }
    }
    throw error;
  }
}
