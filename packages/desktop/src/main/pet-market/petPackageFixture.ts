import { ZipFile } from "yazl";

/** 测试包由标准 ZIP writer 生成，不复用被测解析器。 */
export async function makePetZip(
  entries: readonly { name: string; bytes: Buffer; mode?: number }[],
) {
  const zip = new ZipFile();
  for (const entry of entries) zip.addBuffer(entry.bytes, entry.name, { mode: entry.mode });
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}
