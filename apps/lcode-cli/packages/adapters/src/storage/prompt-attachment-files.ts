import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  createToolArtifactUri,
  type ToolArtifactWriteRequest,
  type ToolArtifactStorePort,
  type ToolArtifactWriteResult,
} from "@lcode/contracts";
import {
  parseArtifactUri,
  sanitizePathSegment,
  extensionForDerivedMediaContentType,
  extensionForBinaryContentType,
} from "./artifact-codecs.js";
import { maybeThrowStorageFsFault } from "./fs-fault-injection.js";

export class PromptAttachmentFiles {
  private stagingReady?: Promise<string>;
  constructor(private readonly rootDir: string) {}

  // MIME 是不可变引用的一部分。路径按完整 ID 散列，任意合法 MIME 长度都不会
  // 溢出文件名，更改 MIME 的引用也无法指向另一种类型的同一份数据。
  promptFile(uri: string): { path: string; contentType: string } | null {
    const { artifactId, sessionId } = parseArtifactUri(uri);
    const marker = /^prompt-v1-[0-9a-f-]{36}\.([\w-]+)$/u.exec(artifactId);
    if (!marker) return null;
    const contentType = Buffer.from(marker[1]!, "base64url").toString("utf8");
    const name = createHash("sha256").update(artifactId).digest("hex");
    const extension =
      extensionForDerivedMediaContentType(contentType) ??
      extensionForBinaryContentType(contentType);
    return {
      contentType,
      path: join(this.rootDir, sanitizePathSegment(sessionId), "prompt-uploads", name + extension),
    };
  }

  async writePromptAttachment(
    input: Parameters<NonNullable<ToolArtifactStorePort["writePromptAttachment"]>>[0],
  ): Promise<ToolArtifactWriteResult> {
    const stage = await this.beginPromptAttachment(input.sessionId, input.mime);
    try {
      await stage.write(0, input.bytes);
      const { ref } = await stage.publish();
      const { artifactId } = parseArtifactUri(ref);
      return {
        id: artifactId,
        uri: ref,
        ...this.promptFile(ref)!,
        bytes: input.bytes.byteLength,
        createdAt: new Date(),
      };
    } catch (error) {
      await stage.discard();
      throw error;
    }
  }

  async beginPromptAttachment(sessionId: ToolArtifactWriteRequest["sessionId"], mime: string) {
    const id = `prompt-v1-${randomUUID()}.${Buffer.from(mime).toString("base64url")}`;
    const uri = createToolArtifactUri(sessionId, id);
    const file = this.promptFile(uri);
    if (!file) throw new Error("Invalid prompt attachment MIME");
    const directory = dirname(file.path);
    await mkdir(directory, { recursive: true });
    const staging = await (this.stagingReady ??= this.preparePromptStaging().catch((error) => {
      this.stagingReady = undefined;
      throw error;
    }));
    const temp = join(staging, `${process.pid}-${randomUUID()}.tmp`);
    const handle = await open(temp, "wx", 0o600);
    let closed = false;
    let confirmedBytes = 0;
    const close = async () => {
      if (!closed) {
        await handle.close();
        closed = true;
      }
    };
    return {
      write: async (offset: number, bytes: Uint8Array) => {
        if (offset !== confirmedBytes) throw new Error("Invalid prompt attachment offset");
        maybeThrowStorageFsFault({ operation: "writeFile", path: temp });
        let filled = 0;
        while (filled < bytes.length) {
          const { bytesWritten } = await handle.write(
            bytes,
            filled,
            bytes.length - filled,
            offset + filled,
          );
          if (!bytesWritten) throw new Error("Incomplete prompt attachment write");
          filled += bytesWritten;
        }
        confirmedBytes += bytes.length;
      },
      publish: async () => {
        if (!closed) {
          // 上次分片写失败可能留下未确认尾部。只有已确认的字节参与发布。
          await handle.truncate(confirmedBytes);
          await close();
        }
        maybeThrowStorageFsFault({ operation: "rename", path: file.path });
        await rename(temp, file.path);
        return { ref: uri };
      },
      discard: async () => {
        await close();
        await unlink(temp).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
      },
    };
  }

  private async preparePromptStaging(): Promise<string> {
    const path = join(this.rootDir, ".prompt-staging");
    await mkdir(path, { recursive: true, mode: 0o700 });
    for (const file of await readdir(path, { withFileTypes: true })) {
      if (!file.isFile()) continue;
      const match = /^(\d+)-[0-9a-f-]{36}\.tmp$/u.exec(file.name);
      if (!match) continue;
      // 多个窗口和工作区共享磁盘目录，只清理已经退出的 writer，保留仍在写入的分片。
      try {
        process.kill(Number(match[1]), 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") {
          await unlink(join(path, file.name)).catch(() => undefined);
        }
      }
    }
    return path;
  }

  async readPromptAttachmentRange(
    input: Parameters<NonNullable<ToolArtifactStorePort["readPromptAttachmentRange"]>>[0],
  ) {
    const file = this.promptFile(input.uri);
    if (!file) return null;
    const handle = await open(file.path, "r");
    try {
      const totalBytes = (await handle.stat()).size;
      if (totalBytes > input.maxBytes) throw new Error("fault.attachment.previewTooLarge");
      if (input.offset < 0 || input.offset > totalBytes)
        throw new Error("fault.attachment.previewRangeInvalid");
      const bytes = Buffer.alloc(Math.min(input.limit, totalBytes - input.offset));
      let filled = 0;
      while (filled < bytes.length) {
        const { bytesRead } = await handle.read(
          bytes,
          filled,
          bytes.length - filled,
          input.offset + filled,
        );
        if (!bytesRead) throw new Error("Incomplete prompt attachment read");
        filled += bytesRead;
      }
      return { bytes, mediaType: file.contentType, totalBytes };
    } finally {
      await handle.close();
    }
  }
}
