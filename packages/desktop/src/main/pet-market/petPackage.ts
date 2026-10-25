import { fromBuffer } from "yauzl";
import { crc32 } from "node:zlib";

/** 包内容只读入有界内存，条目名从不参与磁盘路径构造。 */
export function readPetPackage(bytes: Buffer): Promise<{ manifest: Buffer; sprite: Buffer }> {
  if (bytes.length > 32 * 1024 * 1024) return Promise.reject(Error("Pet package size limit"));
  return new Promise((resolve, reject) => {
    fromBuffer(
      bytes,
      { lazyEntries: true, strictFileNames: true, validateEntrySizes: true },
      (error, zip) => {
        if (error) return reject(error);
        const files = new Map<string, Buffer>();
        let stopped = false;
        const fail = (failure: unknown) => {
          if (!stopped) {
            stopped = true;
            zip.close();
            reject(failure);
          }
        };
        zip.on("error", fail);
        zip.on("entry", (entry) => {
          void (async () => {
            if (stopped) return;
            const cap =
              entry.fileName === "pet.json"
                ? 64 * 1024
                : entry.fileName === "spritesheet.webp"
                  ? 16 * 1024 * 1024
                  : 0;
            if (
              !cap ||
              entry.isEncrypted() ||
              ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000
            )
              throw Error("Invalid pet package entry or path");
            if (files.has(entry.fileName)) throw Error("Duplicate pet package entry");
            if (entry.uncompressedSize > cap) throw Error("Pet package entry size limit");
            const stream = await new Promise<import("node:stream").Readable>((done, bad) =>
              zip.openReadStream(entry, (err, value) => (err ? bad(err) : done(value))),
            );
            const chunks: Buffer[] = [];
            let size = 0;
            for await (const chunk of stream) {
              size += chunk.length;
              if (size > cap) {
                stream.destroy();
                throw Error("Pet package entry size limit");
              }
              chunks.push(Buffer.from(chunk));
            }
            const content = Buffer.concat(chunks, size);
            if (crc32(content) !== entry.crc32) throw Error("Pet package CRC checksum mismatch");
            files.set(entry.fileName, content);
            zip.readEntry();
          })().catch(fail);
        });
        zip.once("end", () => {
          if (stopped) return;
          stopped = true;
          zip.close();
          const manifest = files.get("pet.json"),
            sprite = files.get("spritesheet.webp");
          if (!manifest || !sprite) reject(Error("Missing pet package files"));
          else resolve({ manifest, sprite });
        });
        zip.readEntry();
      },
    );
  });
}
