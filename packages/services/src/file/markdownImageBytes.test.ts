import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFileService } from "./fileService.js";

test("markdown binary preview preserves exact bytes and applies the existing media limit", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lcode-image-preview-"));
  try {
    const path = join(directory, "image.png");
    await writeFile(path, Buffer.from([0, 37, 255]));
    const service = createFileService();
    const bytes = await service.readImagePreviewBytes!({ path });
    assert.ok(bytes instanceof Uint8Array);
    assert.deepEqual([...bytes], [0, 37, 255]);
    await writeFile(path, Buffer.alloc(4 * 1024 * 1024 + 1));
    await assert.rejects(service.readImagePreviewBytes!({ path }), /too large/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
