/**
 * 原因：此前在 while 循环内每拆一帧都执行 stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1)，
 * 对大快照或多帧突发流会产生 O(N^2) 切片，且残留短尾串的 V8 SlicedString 会钉住数十 MiB 父串无法被 GC。
 * 修复依据：改为单游标线性扫描，循环结束后只切一次尾串；当大缓冲区残留短尾串时执行扁平编码拷贝解除父串引用。
 */
export function drainNewlineDelimitedFrames(
  buffer: string,
  onFrame: (frame: string) => boolean,
): string {
  let cursor = 0;
  let newlineIndex = buffer.indexOf("\n", cursor);
  if (newlineIndex < 0) {
    return buffer;
  }
  while (newlineIndex >= 0) {
    const frame = buffer.slice(cursor, newlineIndex);
    cursor = newlineIndex + 1;
    if (!onFrame(frame)) {
      return "";
    }
    newlineIndex = buffer.indexOf("\n", cursor);
  }
  if (cursor >= buffer.length) {
    return "";
  }
  const tail = buffer.slice(cursor);
  return buffer.length >= 65_536 && tail.length <= 4_096
    ? Buffer.from(tail, "utf8").toString("utf8")
    : tail;
}
