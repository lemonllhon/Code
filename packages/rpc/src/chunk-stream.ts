import { VSBuffer } from "./buffer.js";

// ============================================================================
// ChunkStream —— 处理 TCP 的分片和粘包
// ============================================================================

/**
 * TCP 是流式协议，一次 write 不代表对面一次 read 就能完整收到。
 * ChunkStream 把收到的碎片攒起来，按需读取指定字节数。
 */
export class ChunkStream {
  private chunks: VSBuffer[] = [];
  private totalLength = 0;

  get byteLength(): number {
    return this.totalLength;
  }

  acceptChunk(chunk: VSBuffer): void {
    if (chunk.byteLength === 0) return;
    this.chunks.push(chunk);
    this.totalLength += chunk.byteLength;
  }

  /**
   * 预览前 byteCount 字节，但不消费底层缓冲。
   *
   * Socket/stdio 传输天然可能分片。
   * 之前协议层在 body 还没收全时就先把 header read 掉，后续再来的 body
   * 会失去对应的帧头，导致消息永远卡住。这里提供 peek，让调用方先判断
   * “整帧是否已经到齐”，确认足够后再真正消费。
   */
  peek(byteCount: number): VSBuffer | null {
    if (byteCount === 0) return VSBuffer.alloc(0);
    if (this.totalLength < byteCount) {
      return null;
    }

    if (this.chunks[0].byteLength >= byteCount) {
      return this.chunks[0].slice(0, byteCount);
    }

    const result = VSBuffer.alloc(byteCount);
    let offset = 0;
    for (const chunk of this.chunks) {
      if (offset >= byteCount) {
        break;
      }

      const remaining = byteCount - offset;
      const copyLength = Math.min(chunk.byteLength, remaining);
      result.set(copyLength === chunk.byteLength ? chunk : chunk.slice(0, copyLength), offset);
      offset += copyLength;
    }

    return result;
  }

  /** 丢弃前 byteCount 字节 */
  skip(byteCount: number): void {
    if (byteCount > this.totalLength || byteCount < 0) {
      throw new Error(`ChunkStream.skip(${byteCount}) 超出可读范围`);
    }
    let remaining = byteCount;
    let consumed = 0;
    while (remaining > 0) {
      const chunk = this.chunks[consumed];
      if (chunk.byteLength > remaining) {
        // 下一帧可能很大；保留剩余数据的视图，避免处理每个小帧时复制整个尾部。
        this.chunks[consumed] = VSBuffer.wrap(chunk.buffer.subarray(remaining));
        break;
      }
      remaining -= chunk.byteLength;
      consumed++;
    }
    if (consumed) this.chunks.splice(0, consumed);
    this.totalLength -= byteCount;
  }

  /** 读取 byteCount 字节，不够就返回 null */
  read(byteCount: number): VSBuffer | null {
    const first = this.chunks[0];
    const result = first?.byteLength === byteCount ? first : this.peek(byteCount);
    if (result) this.skip(byteCount);
    return result;
  }
}
