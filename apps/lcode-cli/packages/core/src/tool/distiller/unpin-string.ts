export const V8_SLICED_STRING_MIN_CHARS = 13;
export const V8_LARGE_PARENT_THRESHOLD_CHARS = 65_536;

/**
 * Node/Electron V8 对长度 >= 13 字符的 slice/substring/RegExp 捕获会创建 SlicedString，
 * 在堆上持续持有整个父字符串（例如数 MB 的命令输出或记忆全文）。
 * 对需要进入会话历史、落盘预览信封或记忆摘录驻留的短切片，通过 UTF-16LE Buffer 往返强制独立分配。
 */
export function unpinV8SlicedString(excerpt: string, parentLengthHint: number): string {
  if (
    parentLengthHint < V8_LARGE_PARENT_THRESHOLD_CHARS ||
    excerpt.length < V8_SLICED_STRING_MIN_CHARS ||
    excerpt.length >= parentLengthHint
  ) {
    return excerpt;
  }
  return Buffer.from(excerpt, "utf16le").toString("utf16le");
}
