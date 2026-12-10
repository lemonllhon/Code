/** 保留 v2 / recovery kit 的 JSON 字段格式，直接写最终字节，避免巨型 Base64 JSON 输入。 */
export function encodeBackupEnvelope(
  header: Record<string, unknown>,
  ciphertext: readonly Buffer[],
  tag: string,
): Buffer {
  const prefix = Buffer.from(`${JSON.stringify(header).slice(0, -1)},"data":"`);
  const suffix = Buffer.from(`","tag":${JSON.stringify(tag)}}`);
  const size = ciphertext.reduce((sum, chunk) => sum + chunk.length, 0);
  const output = Buffer.allocUnsafe(prefix.length + Math.ceil(size / 3) * 4 + suffix.length);
  let offset = prefix.copy(output);
  const carry = Buffer.allocUnsafe(3);
  let carried = 0;
  for (const chunk of ciphertext) {
    let cursor = 0;
    if (carried) {
      while (carried < 3 && cursor < chunk.length) carry[carried++] = chunk[cursor++]!;
      if (carried === 3) {
        offset += output.write(carry.toString("base64"), offset, "ascii");
        carried = 0;
      }
    }
    // Base64 必须跨 cipher.update 块保留余数；只有最终块允许 padding。
    const end = cursor + Math.floor((chunk.length - cursor) / 3) * 3;
    for (; cursor < end; ) {
      const next = Math.min(cursor + 3 * 64 * 1024, end);
      offset += output.write(chunk.toString("base64", cursor, next), offset, "ascii");
      cursor = next;
    }
    while (cursor < chunk.length) carry[carried++] = chunk[cursor++]!;
  }
  if (carried)
    offset += output.write(carry.subarray(0, carried).toString("base64"), offset, "ascii");
  suffix.copy(output, offset);
  return output;
}
