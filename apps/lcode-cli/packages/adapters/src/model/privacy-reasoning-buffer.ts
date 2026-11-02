import type { ModelEvent } from "@lcode/contracts";

const MAX_BUFFER_BYTES = 8_000_000;
const SEGMENT_CHARACTERS = 4_096;

/** 原因：按分片数拒绝会截断合法长推理；分段编码使内存随字节有界，同时不改变签名块的事件边界。 */
export class PrivacyReasoningBuffer {
  private segments: string[] = [];
  private tail = "";
  private bytes = 0;
  get hasEntries(): boolean {
    return this.bytes > 0;
  }
  push(event: ModelEvent, block?: number): void {
    const line = JSON.stringify([event, block ?? null]) + "\n";
    const size = Buffer.byteLength(line);
    if (this.bytes + size > MAX_BUFFER_BYTES)
      throw new Error("Privacy reasoning buffer budget exceeded");
    this.bytes += size;
    this.tail += line;
    if (this.tail.length >= SEGMENT_CHARACTERS) {
      this.segments.push(this.tail);
      this.tail = "";
    }
  }
  *entries(): Iterable<[ModelEvent, number | null]> {
    for (const segment of [...this.segments, this.tail]) {
      let start = 0;
      while (start < segment.length) {
        const end = segment.indexOf("\n", start);
        yield JSON.parse(segment.slice(start, end)) as [ModelEvent, number | null];
        start = end + 1;
      }
    }
  }
  clear(): void {
    this.segments = [];
    this.tail = "";
    this.bytes = 0;
  }
}
