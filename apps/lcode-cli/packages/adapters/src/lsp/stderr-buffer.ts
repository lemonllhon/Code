const MAX_STDERR_BYTES = 4096;

/** 有界 stderr 环形缓冲，仅用于本机诊断日志，绝不透传到模型或会话事件。 */
export class StderrBuffer {
  private readonly chunks: Buffer[] = [];
  private bytes = 0;

  push(chunk: Buffer) {
    if (!chunk.length) return;
    const slice =
      chunk.length > MAX_STDERR_BYTES ? chunk.subarray(chunk.length - MAX_STDERR_BYTES) : chunk;
    this.chunks.push(slice);
    this.bytes += slice.length;
    while (this.bytes > MAX_STDERR_BYTES && this.chunks.length > 1) {
      this.bytes -= this.chunks.shift()!.length;
    }
    if (this.bytes > MAX_STDERR_BYTES && this.chunks.length === 1) {
      const only = this.chunks[0]!;
      this.chunks[0] = only.subarray(only.length - MAX_STDERR_BYTES);
      this.bytes = this.chunks[0]!.length;
    }
  }

  read(): string {
    if (!this.bytes) return "";
    return Buffer.concat(this.chunks, this.bytes).toString("utf8").trim();
  }
}
