import assert from "node:assert/strict";
import test from "node:test";
import { readWorkspaceImage, staticImageSize } from "./workspace-image-thumbnail.js";
import type { IFileService } from "@lcode/services";

test("avoids flattening animated PNG and leaves unsupported or truncated formats to the decoder", () => {
  const header = Buffer.alloc(45);
  header.write("89504e470d0a1a0a", 0, "hex");
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12);
  header.writeUInt32BE(3200, 16);
  header.writeUInt32BE(800, 20);
  header.write("IDAT", 37);
  assert.deepEqual(staticImageSize(header, "image/png"), { width: 3200, height: 800 });
  header.write("acTL", 37);
  assert.equal(staticImageSize(header, "image/png"), null);
  assert.equal(staticImageSize(header, "image/gif"), null);
  assert.equal(staticImageSize(Buffer.from([255, 216, 255]), "image/jpeg"), null);
  assert.deepEqual(
    staticImageSize(Buffer.from("ffd8ffc0000b0803200c8001001100", "hex"), "image/jpeg"),
    { width: 3200, height: 800 },
  );
});

test("old RPC supports fallback while an actual read error stays terminal", async () => {
  const service = {
    readImagePreviewBytes: async () => {
      throw new Error("Method not found: readImagePreviewBytes");
    },
    readMediaPreview: async () => ({ mediaType: "image/jpeg", dataBase64: "/9g=" }),
  };
  assert.deepEqual(
    (await readWorkspaceImage(service as unknown as IFileService, "a.jpg")).bytes,
    Uint8Array.of(255, 216),
  );
  service.readImagePreviewBytes = async () => {
    throw new Error("disconnected");
  };
  await assert.rejects(
    readWorkspaceImage(service as unknown as IFileService, "a.jpg"),
    /disconnected/,
  );
});
